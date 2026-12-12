// Small machine frames may be inlined by Vite. Keep their bytes in a room-only chunk.
// Life sheets come with the base atlas (assets.ts) because the island map uses them too.
export const inside = import.meta.glob<string>(['../assets/island/machines/*.png'], {
    eager: true,
    import: 'default',
    query: '?url',
});
