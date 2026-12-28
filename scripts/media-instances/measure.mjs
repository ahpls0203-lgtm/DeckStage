// 只在隔离、静音的测试窗口调用。信号接点在元素增益后，不采集系统混音或设备输入。
export async function installMeter(multi=false) {
  const inputs=multi?8:2;
  const ac = new AudioContext({sampleRate:48000});
  await ac.suspend();
  const code = `
    class Meter extends AudioWorkletProcessor {
      process(inputs,outputs) {
        // 不向输出写入原声。每个通道的实际量子和时钟单独保留。
        const data = new Float32Array(inputs.length*128);
        const lengths = inputs.map((input,i) => {
          if(input[0]) data.set(input[0], i*128);
          return input[0]?.length || 0;
        });
        this.port.postMessage({frame:currentFrame,lengths,bytes:data.buffer},[data.buffer]);
        return true;
      }
    }
    registerProcessor("meter", Meter);
  `;
  const url=URL.createObjectURL(new Blob([code],{type:'application/javascript'}));
  await ac.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  const meter=new AudioWorkletNode(ac,'meter',{numberOfInputs:inputs,numberOfOutputs:1,outputChannelCount:[1]});
  const silent=ac.createGain();
  silent.gain.value=0;
  const events=[], packets=[], targets=[], sources=[];
  const stamp=()=>({ms:performance.now(),frame:Math.round(ac.currentTime*ac.sampleRate)});
  meter.port.onmessage=({data})=>packets.push({...data,ms:performance.now()});
  meter.connect(silent).connect(ac.destination);
  const describe=m=>({id:m.closest('[data-spid]')?.dataset.spid,slot:m.dataset.mediaSlotId,
    key:m.dataset.mediaStateKey,input:targets.indexOf(m),
    muted:m.muted,volume:m.volume,paused:m.paused,time:m.currentTime,ended:m.ended,
    error:m.error?.code,ready:m.readyState,src:m.getAttribute('src'),poster:m.getAttribute('poster')});
  function attach(m) {
    const state=describe(m);
    if(!state.id || targets.includes(m)) return;
    let i=['11','12'].indexOf(state.id);
    if(multi){
      const host=m.getRootNode().host;
      const box=host?.closest('.ds-popup-anchor');
      if(box){
        const left=parseFloat(box.style.left)<parseFloat(box.style.width);
        i+=left?(targets[i+2]?6:2):4;
      }else if(!host?.closest('[data-slide-slot]'))return;
    }
    if(i<0 || targets[i]) throw Error('非预期图元或实例重复');
    targets[i]=m;
    // 仅测量时给本进程 Range 请求设匿名跨域，避免 WebAudio 对跨源返回伪静音。
    if(state.src?.startsWith('http://127.0.0.1:')) m.crossOrigin='anonymous';
    const source=ac.createMediaElementSource(m);
    sources.push(source);
    source.connect(meter,0,i);
    events.push({kind:'attach',...state,input:i,...stamp()});
    for(const kind of ['play','playing','ended','error','volumechange','pause','seeking','waiting']){
      m.addEventListener(kind,()=>events.push({kind,...describe(m),...stamp()}));
    }
  }
  // 在挂载出的实际元素首次播放之前订阅，不改写播放、静音和音量。
  const prop=Object.getOwnPropertyDescriptor(ShadowRoot.prototype,'innerHTML');
  Object.defineProperty(ShadowRoot.prototype,'innerHTML',{...prop,set(value){
    prop.set.call(this,value);
    this.querySelectorAll('video,audio').forEach(attach);
  }});
  const play=HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play=function(...args) {
    events.push({kind:'call',wired:targets.includes(this),...describe(this),...stamp()});
    return play.apply(this,args);
  };
  document.querySelectorAll('video,audio').forEach(attach);
  window.measure={
    targets,events,ac,sources,
    ready:()=>packets.length>=16 && ac.state==='running',
    start:()=>events.push({kind:'start',...stamp()}),
    done:()=>targets[0]?.ended && targets[1]?.ended,
    async read(){
      const stop=stamp();
      await ac.suspend();
      await new Promise(resolve=>setTimeout(resolve,80));
      const bytes=new Uint8Array(packets.length*inputs*512);
      const clock=packets.map((p,j)=>{
        bytes.set(new Uint8Array(p.bytes),j*inputs*512);
        return [p.frame,p.ms,...p.lengths];
      });
      let binary='';
      for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
      const result={stop,events,final:targets.map(describe),rate:ac.sampleRate,clock,pcm:btoa(binary)};
      await ac.close();
      return result;
    },
  };
  await ac.resume();
}
