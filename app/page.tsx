"use client";
import {useState,useSyncExternalStore} from 'react';
import {AuthGate} from './auth-gate';
import {employeeLocalMode} from './employee-sync';
import {ProjectShell} from './project-shell';

const subscribe = () => () => {};
const serverMode = () => false;

function EmployeeEntry(){
 const localMode=useSyncExternalStore(subscribe,employeeLocalMode,serverMode);
 const [recovering,setRecovering]=useState(false);
 if(!localMode||recovering)return <ProjectShell/>;
 return <main className="project-workspace"><section className="panel project-module">
  <h1>请使用主机网页版</h1>
  <p>在浏览器打开公司提供的主机内网地址。上传、审核、预览和下载直接由主机处理。</p>
  <h2>处理旧本地资料</h2>
  <p>如果这台电脑还有待上传、失败或冲突的资料，点击右下角状态提示查看或导出。已在主机确认的资料可直接在网页版继续处理。</p>
  <button type="button" onClick={()=>setRecovering(true)}>进入旧本地工作区处理未完成资料</button>
 </section></main>;
}

export default function Home(){return <AuthGate><EmployeeEntry/></AuthGate>;}
