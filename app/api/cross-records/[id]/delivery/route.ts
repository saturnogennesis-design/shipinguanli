import {taskWorkspaceEnabled} from '@/lib/cross-task-scope';
import {documentDownloadBlocker} from '@/lib/cross-document-gate';
import {projectPermission,type AuthUser} from '@/lib/server-auth';
import type {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {setPublication,deliverySignature} from '@/lib/cross-publication';
import {requireCross} from '@/lib/cross-auth';
import {crossRow,crossSourceAvailable,crossEvent,recordVisible,fileVisible,storageKey,type CrossRecord,type CrossFile} from '@/lib/cross-workflow';
import {getMediaStore} from '@/lib/media-store';
import {zipStream} from '@/lib/zip-stream';
import {atomicWrite} from '@/lib/publishing-write';
type Context={params:Promise<{id:string}>};
type DeliveryData={productTitle?:string;tags?:string;description?:string};
async function prepareDelivery(db:DatabaseSync,row:CrossRecord,user:AuthUser,group:boolean){
 const candidates=group?[row,...db.prepare('SELECT * FROM cross_records WHERE main_id=? AND project_id=? ORDER BY id').all(row.id,row.project_id) as CrossRecord[]]:[row];
 const visible=candidates.filter(item=>item.lifecycle!=='deleted'&&recordVisible(db,item,user));
 const selected=visible.filter(item=>item.status==='approved'&&crossSourceAvailable(db,item));
 const store=getMediaStore();
 let skipped=false;
 const packages=[];
 for(const item of selected){
  const version=db.prepare('SELECT snapshot_json FROM cross_versions WHERE record_id=? AND version_number=?').get(item.id,item.version_number);
  if(!version)return Response.json({error:'「'+item.title+'」的审核版本缺失'},{status:409});
  const snapshot=JSON.parse(String(version.snapshot_json)) as {data?:DeliveryData;files:{id:number}[]};
  // Recovery edits update the active attachments without rewriting the approved snapshot.
  const recovered=db.prepare("SELECT 1 FROM cross_events WHERE record_id=? AND version_number=? AND action='recovery_file_change' LIMIT 1").get(item.id,item.version_number);
  const files=recovered
   ?db.prepare('SELECT * FROM cross_files WHERE record_id=? AND active=1 ORDER BY position,id').all(item.id) as CrossFile[]
   :snapshot.files.map(file=>db.prepare('SELECT * FROM cross_files WHERE id=? AND record_id=?').get(file.id,item.id) as CrossFile|undefined);
  if(recovered&&!files.length||files.some(file=>!file))return Response.json({error:'「'+item.title+'」的附件记录不完整，请检查后重试'},{status:409});
  const authorized=files.filter((file):file is CrossFile=>Boolean(file)&&fileVisible(db,file!,user));
  if(authorized.length!==files.length)skipped=true;
  if(!authorized.length){
   if(!group)return Response.json({error:'没有当前产品包文件下载权限'},{status:403});
   continue;
  }
  const missing=new Set(await store.missing(authorized.map(file=>storageKey(file.storage_path))));
  if(missing.size){
   const names=authorized.filter(file=>missing.has(storageKey(file.storage_path))).map(file=>file.file_name);
   return Response.json({error:'「'+item.title+'」缺少 '+names.length+' 个附件：'+names.slice(0,3).join('、')+'。请补齐后重试。'},{status:409});
  }
  packages.push({item,data:snapshot.data??{},files:authorized});
 }
 if(!packages.length)return Response.json({error:'没有可下载文件'},{status:403});
 return {packages,selected,visible,skipped};
}
export async function POST(request:Request,context:Context){const auth=await requireCross(request);if(!auth.user)return auth.response;const {db,user,access}=auth;const row=crossRow(db,Number((await context.params).id),user.projectId!);const b=await request.json().catch(()=>null);if(!row||!recordVisible(db,row,user))return Response.json({error:'资料不存在或无权访问'},{status:404});if(!access.canDownload||b?.publish&&!access.canPublish)return Response.json({error:'没有下载或发布权限'},{status:403});if(b?.publish&&(row.package_type!=='main'||!b.group))return Response.json({error:'只能整包下载并标记发布，子包不能单独发布'},{status:400});if(row.kind!=='package'||row.status!=='approved'||!crossSourceAvailable(db,row))return Response.json({error:'仅正常使用且审核通过的产品包可下载'},{status:409});if(b?.publish&&(db.prepare("SELECT * FROM cross_records WHERE main_id=? AND project_id=? AND (lifecycle='active' OR lifecycle='archived' AND ?=1) AND status='approved'").all(row.id,row.project_id,taskWorkspaceEnabled(db,row.project_id)?1:0) as CrossRecord[]).some(child=>!recordVisible(db,child,user)))return Response.json({error:'没有完整产品包查看范围，不能标记整包发布'},{status:403});const blocked=documentDownloadBlocker(db,row);if(blocked)return Response.json({error:blocked},{status:409});if(b?.publish&&row.lifecycle==='archived')return Response.json({error:'已归档资料不能重新发布，请先取消归档'},{status:409});const group=Boolean(b?.group);if(group&&row.package_type!=='main')return Response.json({error:'请从主图产品整组下载'},{status:400});const plan=await prepareDelivery(db,row,user,group);if(plan instanceof Response)return plan;const token=randomBytes(32).toString('hex');db.prepare('DELETE FROM cross_delivery_intents WHERE expires<?').run(Date.now());db.prepare('INSERT INTO cross_delivery_intents(token,user_id,project_id,record_id,revision,group_download,mark_publish,request_key,expires) VALUES(?,?,?,?,?,?,?,?,?)').run(token,user.id,user.projectId!,row.id,row.revision,b?.group?1:0,b?.publish?1:0,token,Date.now()+120000);return Response.json({url:`/api/cross-records/${row.id}/delivery?projectId=${user.projectId}&token=${token}`});}
export async function GET(request:Request,context:Context){
 const auth=await requireCross(request);if(!auth.user)return auth.response;const {db,user,access}=auth;
 if(!access.canDownload)return Response.json({error:'没有下载权限'},{status:403});
 const row=crossRow(db,Number((await context.params).id),user.projectId!);if(!row||row.kind!=='package'||!recordVisible(db,row,user))return Response.json({error:'产品包不存在或无权访问'},{status:404});if(!crossSourceAvailable(db,row)||row.status!=='approved')return Response.json({error:'仅审核通过资料可下载'},{status:409});
 const blocked=documentDownloadBlocker(db,row);if(blocked)return Response.json({error:blocked},{status:409});const initialSignature=deliverySignature(db,row);const query=new URL(request.url).searchParams,token=query.get('token');const intent=token?db.prepare('SELECT * FROM cross_delivery_intents WHERE token=? AND user_id=? AND project_id=? AND record_id=? AND consumed=0 AND expires>?').get(token,user.id,user.projectId!,row.id,Date.now()):null;if(token&&!intent)return Response.json({error:'下载确认已过期或已使用，请重新确认'},{status:409});if(intent&&Number(intent.revision)!==row.revision)return Response.json({error:'资料已更新，请重新确认下载'},{status:409});if(intent?.mark_publish&&(!access.canPublish||row.package_type!=='main'))return Response.json({error:'没有整包发布权限'},{status:403});const group=intent?Boolean(intent.group_download):query.get('group')==='1';if(group&&row.package_type!=='main')return Response.json({error:'请从主图产品整组下载'},{status:400});
 const plan=await prepareDelivery(db,row,user,group);if(plan instanceof Response)return plan;
 const {packages,selected,visible,skipped}=plan;
 const store=getMediaStore(),entries:Array<{name:string;open:()=>Promise<ReadableStream|null>}>=[];
 for(const {item,data,files:authorized} of packages){
  const prefix=`${item.id}-V${item.version_number}/`;
 if(item.package_type==='main')entries.push({name:prefix+'content.txt',open:async()=>new Blob([['Title',data.productTitle??'','Tags',data.tags??'','Description',data.description??''].join('\n\n')]).stream()});
 authorized.forEach((f,index)=>{const suffix=f.file_name.split('.').pop()?.replace(/[^a-z0-9]/gi,'')||'bin';entries.push({name:prefix+String(index+1).padStart(2,'0')+'.'+suffix,open:async()=>{const current=crossRow(db,row.id,row.project_id);if(!current||current.status!=='approved'||!crossSourceAvailable(db,current)||documentDownloadBlocker(db,current)||deliverySignature(db,current)!==initialSignature)throw Error('审核状态或产品内容已变化，请重新确认下载');const fresh=db.prepare('SELECT * FROM cross_files WHERE id=?').get(f.id) as CrossFile;if(!projectPermission(user,'cross.download',row.project_id)||!fresh||!fileVisible(db,fresh,user))throw Error('文件权限已变化，请重新下载');const object=await store.get(storageKey(f.storage_path));if(!object)throw Error('下载期间原文件缺失，未标记发布');return object.body;}});});}
 if(!entries.length)return Response.json({error:'没有可下载文件'},{status:403});
 const hints=[...(visible.some(item=>item.lifecycle==='archived')?['已归档子包未打包。']:[]),...(visible.some(item=>item.status!=='approved'&&item.lifecycle==='active')?['未通过审核的子包未打包。']:[]),...(skipped?['仅打包当前账号获授权的文档。']:[])];if(hints.length)entries.push({name:'下载说明.txt',open:async()=>new Blob([hints.join('\n')]).stream()});
 if(intent){const taken=db.prepare('UPDATE cross_delivery_intents SET consumed=1 WHERE token=? AND consumed=0').run(token!);if(!taken.changes)return Response.json({error:'下载确认已使用'},{status:409});}
 atomicWrite(db,()=>crossEvent(db,row,user.id,'delivery',{group,versions:selected.map(item=>({id:item.id,version:item.version_number})),hints}));
 const stream=zipStream(entries).pipeThrough(new TransformStream<Uint8Array,Uint8Array>({transform(chunk,c){c.enqueue(chunk);},flush(){crossEvent(db,row,user.id,'download_complete',{group,version:row.version_number});if(intent?.mark_publish){const fresh=crossRow(db,row.id,row.project_id)!;if(fresh.revision!==row.revision||deliverySignature(db,fresh)!==initialSignature)throw Error('下载期间资料已变化，未标记发布');setPublication(db,{id:row.id,project:row.project_id,actor:user.id,revision:row.revision,publish:true,allowed:projectPermission(user,'cross.publish',row.project_id),requestKey:String(intent.request_key)});}}}));
 return new Response(stream,{headers:{'content-type':'application/zip','cache-control':'private, no-store','content-disposition':`attachment; filename="delivery-${row.id}.zip"; filename*=UTF-8''${encodeURIComponent((group?'整组交付包':'交付包')+'-'+row.id+'.zip')}`}});
}
