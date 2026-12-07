// Small machine frames may be inlined by Vite. Keep their bytes in a room-only chunk.
export const inside=import.meta.glob<string>(['../assets/island/machines/*.png','../assets/island/characters/*_life.png'],{eager:true,import:'default',query:'?url'});
