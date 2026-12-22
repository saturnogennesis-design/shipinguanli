import {getLocalDatabase} from '@/db';
import {requireUser,projectPermission,type AuthUser} from '@/lib/server-auth';
import {maySeeProject,isProjectMaster} from '@/lib/project-visibility';
import {fileVisible,type CrossFile} from '@/lib/cross-workflow';
import {mediaRecoveryEnabled,mediaRecoverySetting} from '@/lib/media-recovery-mode';
import type {DatabaseSync} from 'node:sqlite';
import {getMediaStore} from '@/lib/media-store';
import {writeAudit} from '@/lib/audit';

const sources = {
 cross: {name:'跨境资料', from:'cross_files f JOIN cross_records r ON r.id=f.record_id', title:'r.title', scope:'r.project_id', owner:'f.uploader_id', where:'1'},
 material: {name:'素材套', from:'material_files f JOIN material_sets r ON r.id=f.set_id', title:'r.title', scope:'r.account_id', owner:'r.uploader_user_id', where:"f.upload_status='complete' AND f.draft_edit_token IS NULL", checksum:'f.checksum_sha256'},
 video: {name:'内容视频', from:'content_versions f JOIN contents r ON r.id=f.content_id', title:"r.title || ' · V' || f.version_number", scope:'r.account_id', owner:'f.uploaded_by_user_id', where:"f.upload_status='complete' AND f.mime_type<>'application/x-image-set' AND f.source_purged_at IS NULL AND f.deleted_at IS NULL", checksum:'f.checksum_sha256'},
 images: {name:'内容图文', from:'content_version_files f JOIN content_versions v ON v.id=f.version_id JOIN contents r ON r.id=v.content_id', title:"r.title || ' · V' || v.version_number", scope:'r.account_id', owner:'v.uploaded_by_user_id', where:"f.upload_status='complete' AND f.draft_edit_token IS NULL AND v.source_purged_at IS NULL AND v.deleted_at IS NULL"},
 transfer: {name:'中转站', from:'transfer_files f JOIN transfer_packages r ON r.id=f.package_id', title:'r.title', scope:'r.project_id', owner:'f.uploader_id', where:'f.deleted_at IS NULL'},
 reports: {name:'报备附件', from:'work_report_attachments f JOIN work_reports r ON r.id=f.report_id', title:'r.title', scope:'NULL', owner:'f.uploaded_by_user_id', where:'1'},
 notices: {name:'公告附件', from:'notice_attachments f JOIN notices r ON r.id=f.notice_id', title:'r.title', scope:'NULL', owner:'r.author_user_id', where:"f.upload_status='complete'"},
 public: {name:'公共资料', from:'materials f', title:'f.title', scope:'NULL', owner:'f.owner_user_id', where:"f.upload_status='complete'"},
} satisfies Record<string,{name:string;from:string;title:string;scope:string;owner:string;where:string;checksum?:string}>;

type Attachment={id:number;title:string;project:string|null;projectId:number|null;ownerId:number;fileName:string;size:number;key:string;checksum:string|null};
type Source=typeof sources[keyof typeof sources];
function selection(source:Source){
 const checksum='checksum' in source?source.checksum:'NULL';
 return `SELECT f.id,${source.title} AS title,p.name AS project,${source.scope} AS projectId,${source.owner} AS ownerId,f.file_name AS fileName,
   f.file_size AS size,f.storage_path AS key,${checksum} AS checksum
   FROM ${source.from} LEFT JOIN short_video_accounts p ON p.id=${source.scope}
   WHERE (${source.where}) AND f.storage_path<>'' AND f.file_size>0`;
}
async function access(request:Request){
 const auth=await requireUser(request);
 if(!auth.user)return auth.response;
 const db=getLocalDatabase();
 const query=new URL(request.url).searchParams;
 const kind=query.get('kind')??'cross';
 if(!Object.hasOwn(sources,kind))return Response.json({error:'资料类型无效'},{status:400});
 return {db,user:auth.user,query,kind,source:sources[kind as keyof typeof sources]};
}

const checksumFromKey=(key:string)=>{
 const match=/^offline-content[/][^/]+[/][^/]+[/][0-9]+-([a-f0-9]{64})$/i.exec(key);
 return match?.[1];
};
function canRestore(db:DatabaseSync,user:AuthUser,kind:string,row:Attachment){
 if(isProjectMaster(db,user))return true;
 if(row.projectId!==null&&!maySeeProject(db,user,row.projectId))return false;
 if(kind!=='cross')return row.ownerId===user.id;
 if(!row.projectId||!projectPermission(user,'cross.view',row.projectId))return false;
 const file=db.prepare('SELECT * FROM cross_files WHERE id=?').get(row.id) as CrossFile|undefined;
 if(!file)return false;
 const record=db.prepare('SELECT lifecycle FROM cross_records WHERE id=?').get(file.record_id);
 return Boolean(record&&(record.lifecycle!=='deleted'||projectPermission(user,'cross.delete',row.projectId))&&fileVisible(db,file,user));
}

export async function PATCH(request:Request){
 const auth=await access(request);if(auth instanceof Response)return auth;
 const {db,user}=auth;
 if(user.roleCode!=='super_admin')return Response.json({error:'仅超级管理员可设置临时补传'},{status:403});
 const body=await request.json().catch(()=>null);
 if(typeof body?.enabled!=='boolean')return Response.json({error:'开关参数无效'},{status:400});
 db.prepare(`INSERT INTO system_settings(key,value_text,updated_by_user_id) VALUES(?,?,?)
  ON CONFLICT(key) DO UPDATE SET value_text=excluded.value_text,updated_by_user_id=excluded.updated_by_user_id,updated_at=CURRENT_TIMESTAMP`)
  .run(mediaRecoverySetting,body.enabled?'1':'0',user.id);
 await writeAudit(request,{userId:user.id,action:'media.recovery_mode',objectType:'system_settings',objectId:mediaRecoverySetting,details:{enabled:body.enabled}});
 return Response.json({enabled:body.enabled});
}

export async function GET(request:Request){
 const auth=await access(request);if(auth instanceof Response)return auth;
 const {db,query,source,kind,user}=auth;
 const enabled=mediaRecoveryEnabled(db),canManage=user.roleCode==='super_admin';
 if(!enabled)return Response.json({enabled,canManage,kinds:[],rows:[],next:null});
 const search=query.get('q')?.trim().slice(0,160)??'';
 const after=Number(query.get('after')??Number.MAX_SAFE_INTEGER);
 if(!Number.isSafeInteger(after)||after<1)return Response.json({error:'分页参数无效'},{status:400});
 const recordId=Number(query.get('record')??0);
 if(!Number.isSafeInteger(recordId)||recordId<0||recordId&&kind!=='cross')return Response.json({error:'资料参数无效'},{status:400});
 const ownerFilter=kind!=='cross'&&!isProjectMaster(db,user);
 const rows=db.prepare(selection(source)+` AND f.id<? ${recordId?'AND r.id=?':''} ${ownerFilter?'AND '+source.owner+'=?':''} AND
   (instr(${source.title},?)>0 OR instr(f.file_name,?)>0 OR instr(coalesce(p.name,''),?)>0 OR ?='')
   ORDER BY f.id DESC LIMIT 41`).all(after,...(recordId?[recordId]:[]),...(ownerFilter?[user.id]:[]),search,search,search,search) as Attachment[];
 const page=rows.slice(0,40).filter(row=>canRestore(db,user,kind,row));
 const missing=new Set(await getMediaStore().missing(page.map(row=>row.key)));
 return Response.json({
  kinds:Object.entries(sources).map(([key,def])=>({key,name:def.name})),
  rows:page.map(({key,checksum,ownerId,projectId,...row})=>({...row,missing:missing.has(key),checksummed:Boolean(checksum||checksumFromKey(key))})),
  enabled,canManage,next:rows.length>40?rows[39].id:null,
 });
}

export async function PUT(request:Request){
 const auth=await access(request);if(auth instanceof Response)return auth;
 const {db,query,source,kind,user}=auth;
 if(!mediaRecoveryEnabled(db))return Response.json({error:'临时补传已关闭'},{status:403});
 const id=Number(query.get('id'));
 if(!Number.isSafeInteger(id)||id<1||!request.body)return Response.json({error:'请选择要恢复的附件'},{status:400});
 const lookup=db.prepare(selection(source)+' AND f.id=?');
 const row=lookup.get(id) as Attachment|undefined;
 if(!row||!canRestore(db,user,kind,row))return Response.json({error:'附件记录不存在或无权访问'},{status:404});
 const store=getMediaStore();
 if(!(await store.missing([row.key])).length)return Response.json({error:'原附件已存在'},{status:409});
 const offlineChecksum=checksumFromKey(row.key);
 try{
  await store.restoreMissing(row.key,request.body,{size:row.size,checksum:row.checksum||offlineChecksum},()=>{
   if(!mediaRecoveryEnabled(db))throw Error('临时补传已关闭');
   const current=lookup.get(id) as Attachment|undefined;
   if(!current||!canRestore(db,user,kind,current)||current.key!==row.key||current.size!==row.size||current.checksum!==row.checksum){
    throw Error('原附件记录已变化，请刷新后重试');
   }
  });
  await writeAudit(request,{userId:user.id,action:'media.restore_missing',objectType:'attachment',objectId:kind+':'+id,details:{name:row.fileName,size:row.size,checksumVerified:Boolean(row.checksum||offlineChecksum)}});
  return Response.json({ok:true});
 }catch(error){
  return Response.json({error:(error as Error).message},{status:409});
 }
}
