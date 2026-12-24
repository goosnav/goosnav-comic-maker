// A blob link clicked after a long render can lose Safari's user gesture.
// Ask the local launcher to confirm the write, or let the reader click a
// real download link themselves if the launcher cannot reach Downloads.
async function post(path,body,signal) {
  const token=document.querySelector('meta[name="session"]')?.content;
  if(!token || token==='__SESSION__')throw Error('Reopen the launcher to enable direct saves.');
  const response=await fetch('/api/book/'+path,{
    method:'POST',headers:{'X-Session':token},body,signal,
  });
  const result=await response.json();
  if(!response.ok)throw Error(result.error || 'The launcher could not save the file.');
  return result;
}

export async function openDownloads() {
  await post('open-downloads');
}

export async function saveToDownloads(blob,name,signal) {
  const query=new URLSearchParams({name,size:blob.size});
  const result=await post('save?'+query,blob,signal);
  if(!result.path || result.size!==blob.size)throw Error('The launcher did not confirm the whole file.');
  return result.path;
}

export function offerBrowserDownload(dialog,blob,name,reason) {
  const link=dialog.querySelector('a');
  dialog.querySelector('[role=alert]').textContent=reason;
  const url=URL.createObjectURL(blob);
  link.href=url;
  link.download=name;
  link.textContent='Download '+name;
  // WebKit checks blob links inside an iframe as frame navigations. Dispatch
  // the user's click from the same-origin suite without relaxing frame-src.
  if(window.parent!==window)link.onclick=event=>{
    event.preventDefault();
    const a=window.parent.document.createElement('a');
    a.href=link.href;
    a.download=link.download;
    a.hidden=true;
    window.parent.document.body.append(a);
    try {a.click();} finally {a.remove();}
  };
  // Keep the link usable for retries and give the browser time to start
  // reading large files even if the dialog is immediately dismissed.
  dialog.addEventListener('close',()=>{
    link.onclick=null;
    link.removeAttribute('href');
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  },{once:true});
  dialog.showModal();
  link.focus();
}
