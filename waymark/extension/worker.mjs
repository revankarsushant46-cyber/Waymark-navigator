// No background scraping. Stale state on navigation; removal deletes its isolated session.
chrome.tabs.onRemoved.addListener(id=>chrome.storage.session.remove("waymark-tab:"+id));
chrome.tabs.onUpdated.addListener((id,change)=>{
  if(change.status!=="loading")return;
  const key="waymark-tab:"+id;
  chrome.storage.session.get(key).then(data=>{if(data[key])return chrome.storage.session.set({[key]:{...data[key],stale:true}});}).catch(()=>{});
});
