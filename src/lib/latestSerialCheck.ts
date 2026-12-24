/** At most one check is active and the newest pending check replaces older ticks. */
export class LatestSerialCheck {
  private active=false;
  private pending:(()=>Promise<void>)|undefined;
  enqueue(check:()=>Promise<void>){
    this.pending=check;
    if(!this.active)void this.drain();
  }
  clear(){this.pending=undefined;}
  private async drain(){
    this.active=true;
    try{
      while(this.pending){const check=this.pending;this.pending=undefined;try{await check();}catch{/* Owner reports each error; later checks must still run. */}}
    }finally{this.active=false;}
  }
}
