// Capture PCM locally; no audio leaves the application.
class VoiceCapture extends AudioWorkletProcessor {
  constructor(){super();this.buffer=new Float32Array(4096);this.used=0;this.port.onmessage=event=>{if(event.data==='flush'){this.flush();this.port.postMessage({flushed:true});}};}
  flush(){if(this.used){const samples=this.buffer.slice(0,this.used);this.port.postMessage({samples},[samples.buffer]);this.used=0;}}
  process(inputs){const input=inputs[0]?.[0];if(input)for(const sample of input){this.buffer[this.used++]=sample;if(this.used===this.buffer.length)this.flush();}return true;}
}
registerProcessor('cosmocode-voice-capture',VoiceCapture);
