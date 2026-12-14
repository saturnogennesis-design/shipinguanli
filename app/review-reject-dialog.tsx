'use client';
import {useCallback,useId,useRef,useState} from 'react';
import {CenterDialog} from './communication-center';

export function ReviewRejectDialog({title,busy=false,available=true,onClose,onConfirm}:{
 title:string;busy?:boolean;available?:boolean;onClose:()=>void;onConfirm:(reason:string)=>Promise<boolean>;
}){
 const id=useId();
 const input=useRef<HTMLTextAreaElement>(null);
 const [reason,setReason]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false);
 const locked=busy||saving;
 const focus=useCallback((node:HTMLTextAreaElement|null)=>{
  input.current=node;
  if(node)requestAnimationFrame(()=>{if(node.isConnected)node.focus({preventScroll:true});});
 },[]);
 async function submit(){
  if(locked||!available)return;
  if(!reason.trim()){setError('请填写问题位置及退回原因');input.current?.focus();return;}
  setError('');setSaving(true);
  try{
   if(await onConfirm(reason.trim()))onClose();
   else setError('未能退回，请检查提示后重试。');
  }catch(e){setError((e as Error).message);}
  finally{setSaving(false);}
 }
 return <CenterDialog title="确认退回修改" compact closeDisabled={locked} onClose={onClose}>
  <form className="review-reject-form" onSubmit={event=>{event.preventDefault();void submit();}}>
   <p>{title}</p>
   <label htmlFor={id}>退回原因（必填）</label>
   <textarea id={id} aria-label="退回原因" aria-invalid={Boolean(error)} aria-describedby={error?id+'-error':undefined}
    ref={focus} value={reason} maxLength={10000} rows={3} disabled={locked}
    onChange={event=>{setReason(event.target.value);setError('');}} placeholder="请说明问题位置及修改要求"/>
   {error?<p id={id+'-error'} role="alert">{error}</p>:null}
   <footer><button type="button" disabled={locked} onClick={onClose}>取消</button>
    <button type="submit" className="cross-reject-button" disabled={locked||!available}>确定退回</button></footer>
  </form>
 </CenterDialog>;
}
