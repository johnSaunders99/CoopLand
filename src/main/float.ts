import {BrowserWindow,screen} from 'electron';
import type {Update} from '../shared/types';
import {floatCard} from '../shared/float';
import {floatBounds,floatVisible} from './float-rules';
import type {Service} from './service';

// Owns the native window, never the approval or thread state.
export class FloatWindow {
    window?:BrowserWindow;
    ignoring=true;
    private ready=false;
    private stopped=false;
    private sizeKey='';
    private placed?:{x:number;y:number};
    private moveTimer?:ReturnType<typeof setTimeout>;
    constructor(private main:BrowserWindow,private svc:Service,private page:string,private preload:string){
        main.on('show',this.sync).on('hide',this.sync).on('minimize',this.sync).on('restore',this.sync);
        main.once('closed',()=>this.close());
        screen.on('display-removed',this.displaysChanged);
        screen.on('display-metrics-changed',this.displaysChanged);
    }
    private displaysChanged=()=>{this.sizeKey='';this.sync()};
    private create(){
        const w=this.window=new BrowserWindow({show:false,paintWhenInitiallyHidden:false,frame:false,transparent:true,
            backgroundColor:'#00000000',hasShadow:false,resizable:false,skipTaskbar:true,alwaysOnTop:true,
            webPreferences:{preload:this.preload,contextIsolation:true,nodeIntegration:false,sandbox:true}});
        w.removeMenu();
        w.setAlwaysOnTop(true,'floating');
        this.ignoring=true;
        w.setIgnoreMouseEvents(true,{forward:true});
        w.webContents.setWindowOpenHandler(()=>({action:'deny'}));
        w.webContents.on('will-navigate',e=>e.preventDefault());
        w.webContents.on('will-attach-webview',e=>e.preventDefault());
        w.on('move',()=>{
            clearTimeout(this.moveTimer);
            this.moveTimer=setTimeout(()=>this.savePosition(),180);
        });
        w.on('closed',()=>{this.window=undefined;this.ready=false;this.sizeKey='';this.placed=undefined;clearTimeout(this.moveTimer)});
        void w.loadURL(this.page+'#float').then(()=>{if(this.window===w){this.ready=true;this.sync()}})
            .catch(e=>{if(!w.isDestroyed()){console.error(e);w.destroy()}});
        return w;
    }
    private savePosition(){
        const w=this.window;
        if(!w || w.isDestroyed() || !this.placed)return;
        const [x,y]=w.getPosition();
        if(this.placed.x===x&&this.placed.y===y)return;
        try{this.svc.db.saveFloatPosition(x,y)}catch(e){console.error(e);return}
        this.placed={x,y};
        if(!this.stopped)this.svc.pushIndex();
    }
    sync=()=>{
        if(this.stopped||this.main.isDestroyed())return;
        const s=this.svc.db.settings;
        if(!floatVisible(s.float,this.main.isVisible(),this.main.isMinimized())){
            const w=this.window;
            if(w?.isVisible()){
                w.webContents.send('coop:update',{float:'hidden'} satisfies Update);
                w.hide();this.hit(false);
            }
            return;
        }
        const w=this.window??this.create();
        const count=s.islands.length,card=!!floatCard(this.svc.monitor.box.items);
        const key=[count,card,s.float.x,s.float.y].join(':');
        if(this.sizeKey!==key){
            this.sizeKey=key;
            const b=floatBounds(s.float,count,card,screen.getPrimaryDisplay().workArea,screen.getAllDisplays().map(d=>d.workArea));
            this.placed={x:b.x,y:b.y};w.setBounds(b);
        }
        if(this.ready&&!w.isVisible()){
            w.showInactive();
            w.webContents.send('coop:update',{float:'shown'} satisfies Update);
        }
    };
    update(u:Update){
        if('index' in u)this.sync();
        if(this.window?.isVisible())this.window.webContents.send('coop:update',u);
    }
    hit(inside:boolean){
        const w=this.window;
        if(!w)return;
        const ignore=!inside||!w.isVisible();
        if(ignore===this.ignoring)return;
        this.ignoring=ignore;
        if(ignore)w.setIgnoreMouseEvents(true,{forward:true});else w.setIgnoreMouseEvents(false);
    }
    close(){
        if(this.stopped)return;
        this.stopped=true;
        clearTimeout(this.moveTimer);this.savePosition();
        screen.off('display-removed',this.displaysChanged);
        screen.off('display-metrics-changed',this.displaysChanged);
        this.window?.destroy();
    }
}
