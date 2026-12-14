'use client';
import {clientRequestKey} from '@/lib/client-request-key';
import {CrossReviewEdit} from './cross-review-edit';
import {useCallback,useEffect,useId,useRef,useState} from 'react';
import {CenterDialog} from './communication-center';
import {projectApi} from './project-management';
import {ThumbnailImage} from './thumbnail-image';
import {crossMedia} from './cross-components';
import {CrossMediaPreview} from './cross-media-preview';
import {confirmAction} from './confirm-action';
import {states,type Detail,type StoredFile} from './cross-types';
type ReviewResult='approved'|'rejected';
export type ReviewItem={id:number;title:string};
export function CrossReviewQueue({items,project,onProcessed,onClose,onUpdated}:{onUpdated?:()=>Promise<void>;items:ReviewItem[];project:number;onProcessed:(id:number)=>Promise<void>;onClose:()=>void}){
 const tabId=useId();
 const [rejectOpen,setRejectOpen]=useState(false),[rejectError,setRejectError]=useState('');
 const [results,setResults]=useState<Partial<Record<number,ReviewResult>>>({});
 const activeTab=useRef<HTMLButtonElement>(null);
 const [note,setNote]=useState(''),[noteMessage,setNoteMessage]=useState('');
 const noteKey=useRef(''),noteInput=useRef<HTMLTextAreaElement>(null);
 const [reviewEditing,setReviewEditing]=useState(false),[reviewSaving,setReviewSaving]=useState(false);
 const [index,setIndex]=useState(0),[detail,setDetail]=useState<Detail|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[reason,setReason]=useState(''),[error,setError]=useState(''),[message,setMessage]=useState(''),[processed,setProcessed]=useState<number[]>([]),[preview,setPreview]=useState<StoredFile|null>(null);const request=useRef(0),reasonInput=useRef<HTMLTextAreaElement>(null);const item=items[index];
 useEffect(()=>{activeTab.current?.scrollIntoView({block:'nearest',inline:'nearest'});},[index]);
 const focusReason=useCallback((node:HTMLTextAreaElement|null)=>{
  reasonInput.current=node;
  if(node)requestAnimationFrame(()=>{if(node.isConnected)node.focus({preventScroll:true});});
 },[]);
 const load=useCallback(async(id:number,alive:()=>boolean=()=>true)=>{const n=++request.current;setLoading(true);try{const d=await projectApi('/api/cross-records?id='+id+'&projectId='+project+'&background=1') as Detail;if(n!==request.current||!alive())return;setDetail(d);setResults(old=>({...old,[id]:d.row.status==='approved'||d.row.status==='rejected'?d.row.status:undefined}));}catch(e){if(n===request.current&&alive()){setDetail(null);setError((e as Error).message);}}finally{if(n===request.current&&alive())setLoading(false);}},[project]);
 useEffect(()=>{let live=true;const timer=setTimeout(()=>void load(item.id,()=>live),0);return()=>{live=false;clearTimeout(timer);};},[item.id,load]);
 const canReview=Boolean(detail?.access.canReview&&detail.row.lifecycle==='active'&&detail.row.status==='pending'&&detail.row.kind!=='clue');
 async function mayLeave(){return !busy&&!reviewSaving&&(!note.trim()&&!reason.trim()&&!reviewEditing||await confirmAction('当前备注、审核修改或退回原因尚未保存，切换或退出将放弃本次输入。确认继续？'));}
 async function move(next:number){if(next===index||next<0||next>=items.length||!await mayLeave())return;setReviewEditing(false);setDetail(null);setLoading(true);setReason('');setNote('');setNoteMessage('');noteKey.current='';setError('');setMessage('');setPreview(null);setIndex(next);}
 async function close(){if(await mayLeave())onClose();}
 async function saveNote(){
  if(busy||!canReview||!detail||!note.trim())return;
  const {id,revision}=detail.row;
  noteKey.current ||= clientRequestKey();
  setBusy(true);setError('');setNoteMessage('');
  try{
   await projectApi('/api/cross-records/'+id+'?projectId='+project,{action:'review_note',revision,note:note.trim(),requestKey:noteKey.current},'PATCH');
   setNote('');noteKey.current='';setNoteMessage('备注已保存');
   await load(id);
  }catch(e){setError((e as Error).message);await load(id);}
  finally{setBusy(false);}
 }
 function openReject(){
  if(note.trim()){setError('请先保存当前备注');noteInput.current?.focus();return;}
  setError('');setRejectError('');setRejectOpen(true);
 }
 function closeReject(){
  if(busy)return;
  setReason('');setRejectError('');setRejectOpen(false);
 }
 async function review(action:'approve'|'reject'){
  if(busy||!canReview||!detail||rejectOpen!==(action==='reject'))return;
  if(note.trim()){setError('请先保存当前备注');noteInput.current?.focus();return;}
  if(action==='reject'&&!reason.trim()){
   setRejectError('请填写问题位置及退回原因');reasonInput.current?.focus();return;
  }
  const id=detail.row.id,result=action==='approve'?'approved':'rejected';
  setBusy(true);setError('');setRejectError('');
  try{
   const d=await projectApi('/api/cross-records/'+id+'?projectId='+project,{action,revision:detail.row.revision,...(action==='reject'?{reason:reason.trim()}:{})},'PATCH');
   setDetail(old=>old&&old.row.id===id?{...old,row:{...old.row,...d.row}}:old);
   setResults(old=>({...old,[id]:result}));setRejectOpen(false);setReason('');
   setMessage(action==='approve'?'本条已审核通过':'本条已退回修改');
   setProcessed(old=>old.includes(id)?old:[...old,id]);
   try{await onProcessed(id);}catch{setError('本条已处理成功，列表刷新暂未完成，请稍后重新进入。');}
  }catch(e){
   if(action==='reject')setRejectError((e as Error).message);else setError((e as Error).message);
   await load(id);
  }finally{setBusy(false);}
 }
 return <><CenterDialog title="批量审核" closeDisabled={busy||reviewSaving||rejectOpen} onClose={()=>void close()}><div className="cross-review-queue"><div className="review-queue-summary"><span>第 <strong>{index+1}</strong> / {items.length} 条</span><span>本次已处理 {processed.length} 条</span></div>{items.length>1?<div className="review-result-tabs" role="tablist" aria-label="审核资料">
  {items.map((entry,position)=><button type="button" role="tab" key={entry.id}
   id={tabId+'-'+position} aria-controls={tabId+'-panel'} aria-selected={position===index}
   ref={position===index?activeTab:undefined} tabIndex={position===index?0:-1}
   disabled={busy||reviewSaving||loading||rejectOpen} title={entry.title} onClick={()=>void move(position)}
   onKeyDown={event=>{
    const step=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
    if(!step&&event.key!=='Home'&&event.key!=='End')return;
    event.preventDefault();
    const target=event.key==='Home'?0:event.key==='End'?items.length-1:(position+step+items.length)%items.length;
    document.getElementById(tabId+'-'+target)?.focus();
   }}>
   <span>{entry.title}</span>{results[entry.id]?<small className={results[entry.id]}>{results[entry.id]==='approved'?'通过':'不通过'}</small>:null}
  </button>)}
 </div>:null}<div className="cross-review-dialog" id={tabId+'-panel'} role={items.length>1?'tabpanel':undefined} aria-labelledby={items.length>1?tabId+'-'+index:undefined}><div className="review-queue-subject"><div><small>{detail?.row.kind==='mother'?'母版':detail?.row.package_type==='main'?'产品主图':'产品子包'}</small><h3>{detail?.row.title??item.title}</h3></div>{detail?<span className={'scoped-status '+detail.row.status}>{detail.row.lifecycle==='archived'?'已归档':states[detail.row.status]??detail.row.status} · V{detail.row.version_number}</span>:null}</div>{loading?<p role="status">正在读取本条最新审核资料…</p>:detail?<><div className="review-queue-meta"><span>制作人：{detail.row.makerName}</span><span>来源：{detail.parent?.title??'无关联来源'}</span></div><div className="cross-review-previews" aria-label="待审核图片">{detail.files.filter(f=>f.mime_type.startsWith('image/')).map(f=><button key={f.id} aria-label={'审核预览：'+f.file_name} onClick={()=>setPreview(f)}><ThumbnailImage src={crossMedia(f.id,project,true)} alt={f.file_name}/></button>)}</div><div className="cross-review-documents" aria-label="待审核文档和视频">{detail.files.filter(f=>!f.mime_type.startsWith('image/')).map(f=><button key={f.id} type="button" onClick={()=>setPreview(f)}><span aria-hidden="true">{f.mime_type.startsWith('video/')?'▶':'▤'}</span><strong>{f.file_name}</strong><small>大屏预览 ↗</small></button>)}</div>{!detail.files.length?<p className="empty-state">此资料没有可查看的文件，请核对后处理。</p>:null}{canReview?<CrossReviewEdit key={detail.row.id} detail={detail} project={project} onEditing={setReviewEditing} onBusy={setReviewSaving} onSaved={async()=>{await load(detail.row.id);await onUpdated?.();}}/>:null}<details className="panel cross-remarks" open><summary>备注 <span>{detail.notes.length}</span></summary><div className="cross-remarks-body"><div className="cross-remark-list">{detail.notes.map(entry=><article key={entry.id}><p>{entry.body}</p><small>{entry.authorName}</small></article>)}</div>{canReview||note.trim()?<form className="cross-remark-form" onSubmit={e=>{e.preventDefault();void saveNote();}}><label htmlFor="batch-review-note">备注</label><textarea id="batch-review-note" ref={noteInput} value={note} maxLength={10000} rows={2} disabled={busy||reviewEditing||reviewSaving} onChange={e=>{setNote(e.target.value);setNoteMessage('');setError('');}} placeholder="填写当前资料的备注"/><button className="primary-button" disabled={busy||!canReview||reviewEditing||reviewSaving||!note.trim()}>保存备注</button></form>:null}{noteMessage?<p role="status">{noteMessage}</p>:null}</div></details>{!canReview?<p className="review-queue-state">{message||'此条已不在当前账号可审核的待审核状态，可切换其他资料。'}</p>:null}</>:null}{error?<p role="alert">{error}</p>:null}{!loading&&!detail?<button disabled={busy} onClick={()=>{setError('');void load(item.id);}}>重新加载本条</button>:null}</div><div className="review-queue-actions"><span>{canReview?'逐条核对文件后再作出审核决定':message}</span><button className="cross-reject-button" disabled={busy||loading||!canReview||reviewEditing||reviewSaving||rejectOpen} onClick={openReject}>退回修改</button><button className="primary-button" disabled={busy||loading||!canReview||reviewEditing||reviewSaving||rejectOpen} onClick={()=>void review('approve')}>审核通过</button></div><footer className="review-queue-navigation"><div><button disabled={busy||reviewSaving||loading||rejectOpen||index===0} onClick={()=>void move(index-1)}>上一个</button><button disabled={busy||reviewSaving||loading||rejectOpen||index===items.length-1} onClick={()=>void move(index+1)}>下一个</button></div><span>{index+1} / {items.length}</span><button disabled={busy||reviewSaving||rejectOpen} onClick={()=>void close()}>退出</button></footer></div></CenterDialog>{rejectOpen?<CenterDialog title="确认退回修改" compact closeDisabled={busy} onClose={closeReject}>
  <form className="review-reject-form" onSubmit={event=>{event.preventDefault();void review('reject');}}>
   <p>{item.title}</p>
   <label htmlFor={tabId+'-reason'}>退回原因（必填）</label>
   <textarea id={tabId+'-reason'} aria-label="退回原因" aria-invalid={Boolean(rejectError)} ref={focusReason}
    value={reason} maxLength={10000} rows={3} disabled={busy}
    onChange={event=>{setReason(event.target.value);setRejectError('');}} placeholder="请说明问题位置及修改要求"/>
   {rejectError?<p role="alert">{rejectError}</p>:null}
   <footer><button type="button" disabled={busy} onClick={closeReject}>取消</button><button type="submit" className="cross-reject-button" disabled={busy||loading||!canReview}>确定退回</button></footer>
  </form>
 </CenterDialog>:null}{preview&&detail?<CrossMediaPreview file={preview} files={detail.files} project={project} onClose={()=>setPreview(null)}/>:null}</>;
}
