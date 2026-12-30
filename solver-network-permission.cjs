"use strict";
const net=require("node:net");

// Node may deliver a permission denial asynchronously on the socket, or
// throw synchronously. A successful connection, refusal, close without the
// denial, or timeout is not evidence that the permission model is enforced.
function verifyNetworkDenied({createSocket=()=>new net.Socket(),timeoutMs=1000}={}){
 return new Promise((resolve,reject)=>{
  const socket=createSocket();
  let settled=false,timer;
  function finish(error){
   if(settled)return;
   settled=true;
   clearTimeout(timer);
   socket.removeListener("connect",onConnect);
   // Keep the error handler attached until close, to absorb late socket
   // errors during destruction without an unhandled error event.
   socket.destroy();
   if(error)reject(error);else resolve();
  }
  function onError(error){
   finish(error?.code==="ERR_ACCESS_DENIED"?null:new Error("Unexpected network probe error",{cause:error}));
  }
  function onConnect(){finish(Error("Network permission probe unexpectedly connected"));}
  function onClose(){
   socket.removeListener("error",onError);
   if(!settled)finish(Error("Network permission probe closed without permission denial"));
  }
  socket.on("error",onError);
  socket.once("connect",onConnect);
  socket.once("close",onClose);
  timer=setTimeout(()=>finish(Error("Network permission probe timed out")),timeoutMs);
  try{socket.connect({host:"127.0.0.1",port:9});}
  catch(error){onError(error);}
 });
}
module.exports={verifyNetworkDenied};
