'use client';

import {useCallback,useEffect,useState} from 'react';
import {CenterDialog} from './communication-center';
import {confirmAction} from './confirm-action';

type Attachment={id:number;name:string;size:number;missing:boolean};
type Listing={revision:number;media:string;files:Attachment[]};
type Operation='add'|'replace'|'remove'|'rename'|'restore'|'replace_group';
const accepted:Record<string,string>={image:'.jpg,.jpeg,.png,.webp',video:'.mp4,.webm',document:'.pdf,.doc,.docx,.xls,.xlsx'};

export function CrossRecoveryFiles({id,title,onClose,onChanged}:{
 id:number;title:string;onClose:()=>void;onChanged:()=>Promise<void>;
}){
 const endpoint='/api/cross-records/'+id+'/recovery-files';
 const [listing,setListing]=useState<Listing|null>(null),[busy,setBusy]=useState(false);
 const [rename,setRename]=useState<Attachment|null>(null),[name,setName]=useState('');
 const [error,setError]=useState(''),[message,setMessage]=useState('');
 const load=useCallback(async(signal?:AbortSignal)=>{
  try{
   const response=await fetch(endpoint,{cache:'no-store',signal});
   const data=await response.json();
   if(!response.ok)throw Error(data.error??'无法读取附件');
   if(!signal?.aborted)setListing(data);
  }catch(e){if(!signal?.aborted){setListing(null);setError((e as Error).message);}}
 },[endpoint]);
 useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);
 async function change(action:Operation,row?:Attachment,file?:File,group?:File[]){
  if(busy||!listing)return;
  const labels={add:'上传附件',replace:'替换附件',remove:'删除当前附件',rename:'保存文件名',restore:'补传原件',replace_group:'整组替换'};
  if((action==='replace'||action==='remove')&&!await confirmAction('确定'+labels[action]+'「'+row?.name+'」？原附件会保留在历史中。'))return;
  if(action==='replace_group'&&!await confirmAction('用所选 '+group?.length+' 张图片替换当前全部 '+listing.files.length+' 张图片？第一张新图将作为封面。'))return;
  setBusy(true);setError('');setMessage('');
  const query=new URLSearchParams({action,revision:String(listing.revision)});
  if(row)query.set('fileId',String(row.id));
  if(file){query.set('name',file.name);query.set('size',String(file.size));}
  if(action==='rename')query.set('name',name.trim());
  try{
   const url=action==='restore'?'/api/admin/media-recovery?kind=cross&id='+row?.id:endpoint+'?'+query;
   const form=group?new FormData():undefined;
   if(form&&group)for(const image of group)form.append('files',image);
   const response=await fetch(url,{method:action==='restore'?'PUT':'POST',body:form??file});
   const data=await response.json();
   if(!response.ok)throw Error(data.error??'保存失败');
   setRename(null);setMessage(labels[action]+'成功');
   await load();
   try{await onChanged();}catch{setError('文件已保存，刷新资料页面后即可查看。');}
  }catch(e){setError((e as Error).message);await load();}
  finally{setBusy(false);}
 }
 function filePicker(label:string,action:'add'|'replace'|'restore',row?:Attachment){
  return <label>{label}<input type="file" aria-label={row?label+' '+row.name:label} accept={listing?accepted[listing.media]:undefined} disabled={busy} onChange={event=>{
   const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void change(action,row,file);
  }}/></label>;
 }
 return <CenterDialog title="修改文件" onClose={onClose} closeDisabled={busy}>
  <section className="v3-form">
   <h3>{title}</h3>
   {error?<p role="alert">{error}</p>:null}
   {message?<p role="status">{message}</p>:null}
   {listing?<>{listing.media==='image'?<label>批量上传并整组替换<input type="file" aria-label="批量上传并整组替换" accept={accepted.image} multiple disabled={busy} onChange={event=>{
    const group=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';if(group.length)void change('replace_group',undefined,undefined,group);
   }}/></label>:null}{filePicker('上传新附件','add')}
    <div className="table-wrap"><table><thead><tr><th>附件</th><th>状态</th><th>操作</th></tr></thead>
     <tbody>{listing.files.map(row=><tr key={row.id}>
      <td>{rename?.id===row.id?<form onSubmit={event=>{event.preventDefault();void change('rename',row);}}>
       <input aria-label="新文件名" value={name} maxLength={180} required disabled={busy} onChange={event=>setName(event.target.value)}/>
       <button disabled={busy||!name.trim()}>保存名称</button><button type="button" disabled={busy} onClick={()=>setRename(null)}>取消</button>
      </form>:row.name}</td>
      <td>{row.missing?'缺失':'可用'}</td>
      <td>{row.missing?filePicker('补传原件','restore',row):null}{filePicker('替换文件','replace',row)}
       <button type="button" disabled={busy} onClick={()=>{setRename(row);setName(row.name);}}>改名</button>
       <button type="button" disabled={busy} onClick={()=>void change('remove',row)}>删除</button></td>
     </tr>)}</tbody>
    </table></div>
    {!listing.files.length?<p>当前没有附件，可上传新附件。</p>:null}
   </>:!error?<p role="status">正在读取附件…</p>:null}
  </section>
 </CenterDialog>;
}
