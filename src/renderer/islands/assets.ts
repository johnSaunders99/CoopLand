import manifest from '../assets/island/island-manifest.json';
import type {Anim} from './model';

const urls=import.meta.glob<string>('../assets/island/**/*.png',{eager:true,import:'default',query:'?url'});
const sheets=import.meta.glob<{anims:Record<Anim,number[]>}>('../assets/island/characters/*.json',{eager:true,import:'default'});
export const url=(path:string)=>urls['../assets/island/'+path];
export const frames=(meta:string,anim:Anim)=>sheets['../assets/island/'+meta].anims[anim];
export {manifest};
export type Atlas=Record<string,HTMLImageElement>;
let pending:Promise<Atlas>|undefined;
export function loadAtlas(){
    return pending??=Promise.all(Object.entries(urls).map(async ([key,src])=>{
        const image=new Image();image.src=src;await image.decode();
        return [key.slice('../assets/island/'.length),image] as const;
    })).then(Object.fromEntries).catch(error=>{pending=undefined;throw error});
}
