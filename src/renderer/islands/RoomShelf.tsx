import React, { useState } from 'react';
import { outfits, roomFor } from '../../shared/island-art';
import { roomSlots, type RoomSlot } from '../../shared/life';
import type { RoomItem } from '../../shared/town';
import type { Snapshot } from '../../shared/types';
import { useT } from '../language';
import { Thumb } from '../life';
import { url } from './assets';
import { roomDecor, roomSpot } from './room-decor';

type Props = {
    s: Snapshot;
    items: RoomItem[];
    busy: boolean;
    place: (item: RoomItem, slot: RoomSlot | null) => void;
    shop: () => void;
};

export function RoomShelf({ s, items, busy, place, shop }: Props) {
    const t = useT();
    const [island, choose] = useState(''),
        [slot, select] = useState<RoomSlot>('room-left');
    const options = outfits(s.settings.islands, s.models);
    const owner = options.find(o => o.island.id === island) ?? options[0];
    if (!owner) return <p className="town-note">{t('town.roomHint')}</p>;
    const room = roomFor(owner.island, owner.terrain.key);
    const pieces = items.filter(i => i.island === owner.island.id);
    const taken = pieces.find(i => i.room === slot);
    const horizontal = (px: number) => (100 * px) / room.size[0] + '%';
    const vertical = (px: number) => (100 * px) / room.size[1] + '%';
    const [x, y] = roomSpot(room.key, slot);
    return (
        <>
            <label className="town-select">
                {t('life.placeOn')}
                <select
                    data-testid="town-room-owner"
                    value={owner.island.id}
                    title={owner.island.name}
                    onChange={e => choose(e.target.value)}
                >
                    {options.map(o => (
                        <option key={o.island.id} value={o.island.id}>
                            {o.island.name}
                        </option>
                    ))}
                </select>
            </label>
            <div className="town-interior" aria-hidden="true">
                <img src={url(room.image)} alt="" />
                {roomDecor(room.key, pieces).map(p => (
                    <img
                        key={p.slot}
                        src={url(p.image)}
                        alt=""
                        style={{
                            left: horizontal(p.left),
                            top: vertical(p.top),
                            width: horizontal(p.width),
                        }}
                    />
                ))}
                <span
                    style={{
                        left: horizontal(x - 15),
                        top: vertical(y - 24),
                        width: horizontal(30),
                        height: vertical(28),
                    }}
                />
            </div>
            <div className="town-slots indoor">
                {roomSlots.map(target => {
                    const piece = pieces.find(i => i.room === target);
                    return (
                        <button
                            key={target}
                            aria-pressed={slot === target}
                            data-testid={'town-' + target}
                            onClick={() => select(target)}
                        >
                            {t('town.' + target)}
                            <small>{piece ? t('life.item.' + piece.item) : t('town.empty')}</small>
                        </button>
                    );
                })}
            </div>
            <p className="town-note">{t(pieces.length ? 'town.roomHint' : 'town.roomEmpty')}</p>
            <ul className="town-shelf">
                {pieces.map(i => {
                    const back = i.room === slot || !!i.slot;
                    return (
                        <li key={i.id}>
                            <Thumb id={i.item} />
                            <span>
                                <strong>{t('life.item.' + i.item)}</strong>
                                <small>
                                    {i.slot
                                        ? t('town.park') + ' · ' + t('town.' + i.slot)
                                        : i.room
                                          ? t('town.' + i.room)
                                          : owner.island.name}
                                </small>
                            </span>
                            <button
                                data-testid={'town-room-item-' + i.id}
                                disabled={busy || (!back && !!taken)}
                                onClick={() => place(i, back ? null : slot)}
                            >
                                {t(back ? 'town.takeBack' : i.room ? 'town.move' : 'town.place')}
                            </button>
                        </li>
                    );
                })}
            </ul>
            <button onClick={shop}>{t('town.shop')} →</button>
        </>
    );
}
