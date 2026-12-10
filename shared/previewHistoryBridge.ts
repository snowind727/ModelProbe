/** Forward history gestures at content boundaries without opening the sandbox origin. */
export function buildPreviewHistoryBridge(channelId: string, touchOnEnd = false): string {
  const id = JSON.stringify(channelId).replace(/</g, "\\u003c");
  return `<style>html{overscroll-behavior-y:contain!important}</style><script>(function(){
  var cid=${id},lastY=null,touchDelta=0,touchOnEnd=${touchOnEnd};
  function canScroll(target,delta){
    for(var node=target instanceof Element?target:target.parentElement;node;node=node.parentElement){
      var root=node===document.scrollingElement;
      if((root||/auto|scroll|overlay/.test(getComputedStyle(node).overflowY))&&node.scrollHeight>node.clientHeight+1){
        if(delta>0&&node.scrollTop+node.clientHeight<node.scrollHeight-1)return true;
        if(delta<0&&node.scrollTop>1)return true;
      }
    }
    return false;
  }
  function send(delta){parent.postMessage({type:"mp-preview-history-scroll",id:cid,delta:delta},"*");}
  function forward(event,delta,touch){
    if(!delta||event.defaultPrevented||canScroll(event.target,delta)){if(touch)touchDelta=0;return;}
    event.preventDefault();
    if(touch&&touchOnEnd)touchDelta+=delta;else send(delta);
  }
  addEventListener("wheel",function(event){
    if(event.ctrlKey||event.shiftKey||Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
    forward(event,event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?innerHeight:1));
  },{passive:false});
  addEventListener("touchstart",function(event){lastY=event.touches.length===1?event.touches[0].screenY:null;touchDelta=0;},{passive:true});
  addEventListener("touchmove",function(event){
    if(lastY===null||event.touches.length!==1)return;
    var y=event.touches[0].screenY,delta=lastY-y;lastY=y;
    forward(event,delta,true);
  },{passive:false});
  addEventListener("touchend",function(){if(touchOnEnd&&touchDelta)send(touchDelta);lastY=null;touchDelta=0;},{passive:true});
  addEventListener("touchcancel",function(){lastY=null;touchDelta=0;},{passive:true});
})();</script>`;
}
