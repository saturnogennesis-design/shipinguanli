'use client';

import {useCallback,useEffect,useState} from 'react';
import {confirmAction} from './confirm-action';

type Attachment={id:number;title:string;project:string|null;fileName:string;size:number;missing:boolean;checksummed:boolean};
type Result={enabled:boolean;canManage:boolean;kinds:{key:string;name:string}[];rows:Attachment[];next:number|null};
const endpoint='/api/admin/media-recovery';

async function recoveryRequest(url:string,init?:RequestInit):Promise<Result>{
 const response=await fetch(url,{cache:'no-store',...init});
 const data=await response.json();
 if(!response.ok)throw Error(data.error??'附件恢复操作失败');
 return data;
}

export function MediaRecovery({recordId,onModeChange}:{recordId?:number;onModeChange?:(enabled:boolean)=>void}){
 const [kind,setKind]=useState('cross'),[input,setInput]=useState(''),[query,setQuery]=useState('');
 const [cursor,setCursor]=useState<number[]>([]),[result,setResult]=useState<Result|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const after=cursor.at(-1);
 const params=new URLSearchParams({kind,q:query});
 if(after)params.set('after',String(after));
 if(recordId)params.set('record',String(recordId));
 const url=endpoint+'?'+params;
 const load=useCallback(async(signal?:AbortSignal)=>{
  try{const next=await recoveryRequest(url,{signal});if(!signal?.aborted)setResult(next);}
  catch(e){if(!signal?.aborted)setError((e as Error).message);}
 },[url]);
 useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);

 async function toggle(){
  if(!result||busy)return;
  const enabled=!result.enabled;
  if(!await confirmAction(enabled?'开启临时补传？有权访问对应资料的账号可为缺失附件补回原件。':'关闭临时补传？正在传输且尚未写入的附件将停止恢复。'))return;
  setBusy(true);setError('');setMessage('');
  try{
   await recoveryRequest(endpoint,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({enabled})});
   onModeChange?.(enabled);await load();
   setMessage(enabled?'已开启临时补传':'已关闭临时补传');
  }catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }

 async function upload(row:Attachment,file:File){
  if(busy||!result?.enabled)return;
  setError('');setMessage('');
  if(file.size!==row.size){setError('所选文件大小和原附件不一致，请重新选择原件副本。');return;}
  const check=row.checksummed?'系统会校验文件内容。':'这条记录只有文件大小可校验，请核对资料和原件。';
  if(!await confirmAction('确认将「'+file.name+'」补回「'+row.title+'」的「'+row.fileName+'」？'+check))return;
  setBusy(true);
  try{
   await recoveryRequest(endpoint+'?'+new URLSearchParams({kind,id:String(row.id)}),{method:'PUT',body:file});
   setMessage('已补回「'+row.fileName+'」，可刷新原资料预览。');await load();
  }catch(e){setError((e as Error).message);}
  finally{setBusy(false);}
 }

 return <section className="panel v3-form">
  {!recordId?<h2>临时附件补传</h2>:null}
  {!recordId&&result?.canManage?<div><button type="button" disabled={busy} onClick={()=>void toggle()}>{result.enabled?'关闭临时补传':'开启临时补传'}</button></div>:null}
  {error?<p role="alert">{error}</p>:null}
  {message?<p role="status">{message}</p>:null}
  {!result&&!error?<p role="status">正在读取附件…</p>:null}
  {result&&!result.enabled?<p>临时补传已关闭。</p>:null}
  {result?.enabled?<>
   {!recordId?<form className="v3-filter" onSubmit={event=>{event.preventDefault();setCursor([]);setQuery(input.trim());setError('');}}>
    <label>资料类型 <select value={kind} disabled={busy} onChange={event=>{setKind(event.target.value);setCursor([]);setResult(null);setError('');}}>{result.kinds.map(item=><option value={item.key} key={item.key}>{item.name}</option>)}</select></label>
    <label>搜索 <input value={input} maxLength={160} onChange={event=>setInput(event.target.value)} placeholder="资料名称、附件名或项目"/></label>
    <button disabled={busy}>搜索</button>
   </form>:null}
   <div className="table-wrap"><table>
    <thead><tr><th>资料</th><th>原附件</th><th>大小</th><th>操作</th></tr></thead>
    <tbody>{result.rows.map(row=><tr key={row.id}>
     <td>{row.title}{row.project?<small> · {row.project}</small>:null}</td><td>{row.fileName}</td><td>{row.size.toLocaleString('zh-CN')} 字节</td>
     <td>{row.missing?<label>补传原件 <input type="file" aria-label={'补传 '+row.fileName} disabled={busy} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void upload(row,file);}}/></label>:'文件已存在'}</td>
    </tr>)}</tbody>
   </table></div>
   {!result.rows.length?<p>这页没有可查看的附件。</p>:null}
   {cursor.length||result.next?<footer><button disabled={busy||!cursor.length} onClick={()=>setCursor(old=>old.slice(0,-1))}>上一页</button><button disabled={busy||!result.next} onClick={()=>{const next=result.next;if(next)setCursor(old=>[...old,next]);}}>下一页</button></footer>:null}
  </>:null}
 </section>;
}
