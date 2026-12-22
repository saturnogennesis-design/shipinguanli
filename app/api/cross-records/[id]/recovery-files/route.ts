import {randomUUID} from 'node:crypto';
import {requireCross} from '@/lib/cross-auth';
import {crossEvent,crossRow,fileVisible,recordVisible,storageKey,type CrossFile} from '@/lib/cross-workflow';
import {getMediaStore} from '@/lib/media-store';
import {mediaRecoveryEnabled} from '@/lib/media-recovery-mode';
import {atomicWrite} from '@/lib/publishing-write';
import {matchesReportSignature,reportAttachmentName,reportFileType} from '@/lib/report-attachments';

type Context={params:Promise<{id:string}>};
const unavailable=()=>Response.json({error:'临时补传已关闭'},{status:403});

async function scope(request:Request,context:Context){
 const auth=await requireCross(request);if(!auth.user)return auth.response;
 const {db,user,access}=auth;
 if(!mediaRecoveryEnabled(db))return unavailable();
 const id=Number((await context.params).id);
 function visibleRecord(){
  const row=crossRow(db,id,user.projectId!);
  return row&&(row.lifecycle!=='deleted'||access.canDelete)&&recordVisible(db,row,user)?row:null;
 }
 const row=visibleRecord();
 if(!row)return Response.json({error:'资料不存在或无权访问'},{status:404});
 const media=row.kind==='package'?String(db.prepare('SELECT media_type FROM cross_business_types WHERE project_id=? AND code=?').get(row.project_id,row.package_type)?.media_type):'image';
 return {db,user,row,media,visibleRecord};
}

export async function GET(request:Request,context:Context){
 const auth=await scope(request,context);if(auth instanceof Response)return auth;
 const {db,user,row,media}=auth;
 const files=(db.prepare('SELECT * FROM cross_files WHERE record_id=? AND active=1 ORDER BY position,id').all(row.id) as CrossFile[]).filter(file=>fileVisible(db,file,user));
 const missing=new Set(await getMediaStore().missing(files.map(file=>storageKey(file.storage_path))));
 return Response.json({revision:row.revision,media,files:files.map(file=>({id:file.id,name:file.file_name,size:file.file_size,missing:missing.has(storageKey(file.storage_path))}))});
}

const maxImageBytes=20*1024*1024;
const maxBatchBytes=200*1024*1024;
const imageTypes:Record<string,string>={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'};

async function replaceImageSet(request:Request,auth:Exclude<Awaited<ReturnType<typeof scope>>,Response>,revision:number){
 const {db,user,row,media,visibleRecord}=auth;
 if(media!=='image')return Response.json({error:'只有图片资料可以整组替换'},{status:400});
 if(revision!==row.revision)return Response.json({error:'资料已更新，请重新打开后再试'},{status:409});
 const store=getMediaStore(),staged:string[]=[];
 try{
  const bodyLimit=maxBatchBytes+1024*1024;
  if(!request.body||Number(request.headers.get('content-length'))>bodyLimit)throw Error('整组图片总大小不能超过 200 MB');
  let received=0;
  const bounded=request.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
   transform(chunk,controller){
    received+=chunk.length;
    if(received>bodyLimit)throw Error('整组图片总大小不能超过 200 MB');
    controller.enqueue(chunk);
   },
  }));
  const form=await new Response(bounded,{headers:request.headers}).formData();
  const files=form.getAll('files');
  if(files.length<1||files.length>50)throw Error('请选择 1 到 50 张图片');
  if(files.reduce((total,entry)=>total+(entry instanceof File?entry.size:0),0)>maxBatchBytes)throw Error('整组图片总大小不能超过 200 MB');
  const images:{file:File;name:string;mime:string}[]=[];
  for(const file of files){
   if(!(file instanceof File)||file.size<1||file.size>maxImageBytes)throw Error('单张图片大小须在 20 MB 以内');
   const name=reportAttachmentName(file.name);
   const extension=name.split('.').pop()?.toLowerCase()??'';
   const mime=Object.hasOwn(imageTypes,extension)?imageTypes[extension]:'';
   const head=new Uint8Array(await file.slice(0,16).arrayBuffer());
   if(!mime||!matchesReportSignature(extension==='jpeg'?'jpg':extension,head))throw Error('图片格式无效：'+name);
   images.push({file,name,mime});
  }
  for(const image of images){
   const key=`cross/${row.project_id}/${row.id}/${randomUUID()}`;
   staged.push(key);
   await store.put(key,image.file.stream(),{httpMetadata:{contentType:image.mime}});
  }
  const next=atomicWrite(db,()=>{
   if(!mediaRecoveryEnabled(db))throw Error('临时补传已关闭');
   const current=visibleRecord();
   if(!current||current.revision!==revision)throw Error('资料已更新或权限已变化，请重新打开');
   const previous=db.prepare('SELECT * FROM cross_files WHERE record_id=? AND active=1 ORDER BY position,id').all(row.id) as CrossFile[];
   if(previous.some(file=>!fileVisible(db,file,user)))throw Error('当前图片组包含无权访问的附件');
   const insert=db.prepare('INSERT INTO cross_files(record_id,storage_path,file_name,mime_type,file_size,uploader_id,position) VALUES(?,?,?,?,?,?,?) RETURNING id');
   const fileIds=images.map((image,position)=>Number(insert.get(row.id,staged[position],image.name,image.mime,image.file.size,user.id,position)!.id));
   const deactivate=db.prepare('UPDATE cross_files SET active=0 WHERE id=?');
   for(const file of previous)deactivate.run(file.id);
   db.prepare('UPDATE cross_records SET revision=revision+1,cover_file_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(fileIds[0],row.id);
   crossEvent(db,current,user.id,'recovery_file_change',{operation:'replace_group',previousFileIds:previous.map(file=>file.id),fileIds});
   return revision+1;
  });
  return Response.json({revision:next});
 }catch(error){
  await Promise.all(staged.map(key=>store.delete(key).catch(()=>undefined)));
  return Response.json({error:(error as Error).message},{status:409});
 }
}

export async function POST(request:Request,context:Context){
 const auth=await scope(request,context);if(auth instanceof Response)return auth;
 const {db,user,row,media,visibleRecord}=auth;
 const query=new URL(request.url).searchParams;
 const operation=query.get('action'),revision=Number(query.get('revision')),fileId=Number(query.get('fileId'));
 if(operation==='replace_group'&&Number.isSafeInteger(revision))return replaceImageSet(request,auth,revision);
 if(!['add','replace','remove','rename'].includes(operation??'')||!Number.isSafeInteger(revision)||operation!=='add'&&(!Number.isSafeInteger(fileId)||fileId<1)){
  return Response.json({error:'附件操作无效'},{status:400});
 }
 const store=getMediaStore();
 const findFile=()=>db.prepare('SELECT * FROM cross_files WHERE id=? AND record_id=? AND active=1').get(fileId,row.id) as CrossFile|undefined;
 const uploading=operation==='add'||operation==='replace';
 const key=uploading?`cross/${row.project_id}/${row.id}/${randomUUID()}`:null;
 let staged=false;
 try{
  if(revision!==row.revision)throw Error('资料已更新，请重新打开后再试');
  const original=findFile();
  if(operation!=='add'&&(!original||!fileVisible(db,original,user)))throw Error('附件不存在或无权访问');
  const rawName=query.get('name')??'';
  if((uploading||operation==='rename')&&!rawName.trim())throw Error('请填写文件名');
  const name=reportAttachmentName(rawName);
  let mime='',size=0;
  if(key){
   const limit=media==='video'?512*1024*1024:20*1024*1024;
   const declared=Number(query.get('size'));
   const extension=name.split('.').pop()?.toLowerCase()??'';
   const doc=media==='document'?reportFileType(name,'RPT-DAILY'):null;
   const videoTypes:Record<string,string>={mp4:'video/mp4',webm:'video/webm'};
   mime=media==='image'?imageTypes[extension]??'':media==='video'?videoTypes[extension]??'':doc?.mimeType??'';
   if(!request.body||!mime||!Number.isSafeInteger(declared)||declared<1||declared>limit)throw Error('文件格式或大小不符合当前资料类型');
   const head=new Uint8Array(16);
   const stream=request.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(chunk,controller){
     if(size+chunk.length>declared)throw Error('文件大小与申报不一致');
     if(size<head.length)head.set(chunk.subarray(0,head.length-size),size);
     size+=chunk.length;controller.enqueue(chunk);
    },
    flush(){
     if(size!==declared)throw Error('文件上传不完整');
     const valid=media==='video'?(extension==='mp4'?new TextDecoder().decode(head.slice(4,8))==='ftyp':head[0]===0x1a&&head[1]===0x45&&head[2]===0xdf&&head[3]===0xa3):
      matchesReportSignature(extension==='jpeg'?'jpg':extension,head);
     if(!valid)throw Error('文件内容与格式不符');
    },
   }));
   staged=true;
   await store.put(key,stream,{httpMetadata:{contentType:mime}});
  }
  const next=atomicWrite(db,()=>{
   if(!mediaRecoveryEnabled(db))throw Error('临时补传已关闭');
   const current=visibleRecord();
   if(!current||current.revision!==revision)throw Error('资料已更新或权限已变化，请重新打开');
   const file=findFile();
   if(operation!=='add'&&(!file||!fileVisible(db,file,user)))throw Error('原附件已变化');
   let replacementId:number|null=null;
   if(key){
    const count=Number(db.prepare('SELECT count(*) AS n FROM cross_files WHERE record_id=? AND active=1').get(row.id)?.n);
    if(operation==='add'&&count>=(media==='video'?1:media==='document'?20:50))throw Error('附件数量已达上限，请使用替换');
    const position=file?.position??Number(db.prepare('SELECT coalesce(max(position),-1)+1 AS n FROM cross_files WHERE record_id=? AND active=1').get(row.id)?.n);
    replacementId=Number(db.prepare('INSERT INTO cross_files(record_id,storage_path,file_name,mime_type,file_size,uploader_id,position,shared_json) VALUES(?,?,?,?,?,?,?,?) RETURNING id').get(row.id,key,name,mime,size,user.id,position,file?.shared_json??'[]')!.id);
   }
   if(file&&(operation==='remove'||operation==='replace'))db.prepare('UPDATE cross_files SET active=0 WHERE id=?').run(file.id);
   if(file&&operation==='rename'){
    const ext=(value:string)=>value.includes('.')?value.split('.').pop()!.toLowerCase():'';
    if(ext(file.file_name)!==ext(name))throw Error('改名时请保留原文件扩展名');
    db.prepare('UPDATE cross_files SET file_name=? WHERE id=?').run(name,file.id);
   }
   const coverId=file&&current.cover_file_id===file.id&&(operation==='remove'||operation==='replace')?replacementId:current.cover_file_id;
   db.prepare('UPDATE cross_records SET revision=revision+1,cover_file_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(coverId,row.id);
   crossEvent(db,current,user.id,'recovery_file_change',{operation,previousFileId:file?.id,previousName:file?.file_name,fileId:replacementId??(operation==='rename'?file?.id:undefined),name:operation==='remove'?undefined:name});
   return revision+1;
  });
  return Response.json({revision:next});
 }catch(error){
  if(key&&staged)await store.delete(key).catch(()=>undefined);
  return Response.json({error:(error as Error).message},{status:409});
 }
}
