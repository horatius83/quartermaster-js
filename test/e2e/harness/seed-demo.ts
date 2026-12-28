// The demo seed every end-to-end test starts from: a sample party, catalog and stores to click around in.
// Logins: admin / quartermaster, dm / dungeon123, and players bryn, tamsin, oskar, wren (password: adventure).
// A second, smaller campaign has one player, sela (password: adventure), and one shop.

import { hashPassword } from '../../../src/auth/passwords.js';
import { now } from '../../../src/lib/text.js';
import { createCampaign } from '../../../src/repo/campaigns.js';
import { addToInventory } from '../../../src/repo/inventory.js';
import { categories, setItemTags } from '../../../src/repo/items.js';
import { logInventory } from '../../../src/repo/log.js';
import type { AppDb } from './app-db.js';

/** Fill an empty database (just opened by openAppDb) with the demo. */
export async function seedDemo({ conn: db, ctx }: AppDb): Promise<void> {
  if (Number(await db.val('SELECT COUNT(*) FROM users')) > 0) {
    throw new Error('The database already has users. The seed only runs on an empty install.');
  }
  const cat: Record<string, number> = {};
  for (const c of await categories(ctx)) {
    cat[c.slug] = Number(c.id);
  }
  const insert = async (sql: string, params: (string | number | null)[]) => (await db.run(sql, params)).insertId;

  await ctx.transaction(async (ctx) => {
    await insert("INSERT INTO users (username, password_hash, role, created_at) VALUES ('admin', ?, 'admin', ?)", [await hashPassword(ctx, 'quartermaster'), now()]);
    const dm = await insert("INSERT INTO users (username, password_hash, role, created_at) VALUES ('dm', ?, 'dm', ?)", [await hashPassword(ctx, 'dungeon123'), now()]);
    const campaign = await createCampaign(ctx, 'The Sunken Crown', dm);
    const winter = await createCampaign(ctx, 'Winter’s Teeth', dm);

    const party: [string, string, string, number, number][] = [
      ['bryn', 'Bryn Ashvale', 'Fighter 5', 41200, 240],
      ['tamsin', 'Tamsin Reed', 'Ranger 5', 28800, 165],
      ['oskar', 'Oskar Vell', 'Wizard 5', 51700, 120],
      ['wren', 'Wren Holloway', 'Rogue 5', 6700, 150],
    ];
    const playerHash = await hashPassword(ctx, 'adventure');
    const chars: Record<string, number> = {};
    for (const [user, name, klass, coin, cap] of party) {
      const uid = await insert("INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, 'player', ?)", [user, playerHash, now()]);
      chars[user] = await insert(
        'INSERT INTO characters (campaign_id, user_id, name, class_label, coin_cp, carry_capacity, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [campaign, uid, name, klass, coin, cap, now()],
      );
    }

    // name, category, weight, price (cp) — prices from the 5e SRD
    const catalog: [string, string, number, number][] = [
      ['Longsword', 'weapon', 3, 1500], ['Battleaxe', 'weapon', 4, 1000], ['Warhammer', 'weapon', 2, 1500],
      ['Shortbow', 'weapon', 2, 2500], ['Longbow', 'weapon', 2, 5000], ['Light crossbow', 'weapon', 5, 2500],
      ['Dagger', 'weapon', 1, 200], ['Quarterstaff', 'weapon', 4, 20],
      ['Chain mail', 'armor', 55, 7500], ['Scale mail', 'armor', 45, 5000], ['Leather armor', 'armor', 10, 1000], ['Shield', 'armor', 6, 1000],
      ['Arrows (20)', 'ammunition', 1, 100], ['Crossbow bolts (20)', 'ammunition', 1.5, 100],
      ['Potion of Healing', 'consumable', 0.5, 5000], ['Antitoxin', 'consumable', 0, 5000], ['Alchemist’s fire', 'consumable', 1, 5000], ['Rations (1 day)', 'consumable', 2, 50],
      ['Hempen rope (50 ft)', 'gear', 10, 100], ['Quiver', 'gear', 1, 100], ['Healer’s kit', 'gear', 3, 500], ['Torch', 'gear', 1, 1],
      ['Thieves’ tools', 'tool', 1, 2500], ['Smith’s tools', 'tool', 8, 2000], ['Herbalism kit', 'tool', 3, 500],
      ['Bag of Holding', 'magic', 15, 0], ['Driftglobe', 'magic', 1, 0],
      ['Silver locket', 'treasure', 0, 2500],
    ];
    const item: Record<string, number> = {};
    for (const [name, slug, weight, price] of catalog) {
      item[name] = await insert('INSERT INTO items (name, category_id, weight, price_cp) VALUES (?, ?, ?, ?)', [name, cat[slug]!, weight, price]);
    }

    // A few descriptions, so the shop and the stock form have something to show.
    const descriptions: Record<string, string> = {
      Longsword: 'Martial melee weapon. 1d8 slashing, versatile (1d10).',
      Shield: 'Carried in one hand. +2 to Armor Class while you wield it.',
      'Potion of Healing': 'A red liquid that glimmers when shaken. Drinking it restores 2d4 + 2 hit points.',
      Torch: 'Burns for 1 hour, shedding bright light for 20 feet and dim light for 20 feet beyond.',
      'Bag of Holding': 'Its inside is far larger than its outside: up to 500 pounds, not exceeding 64 cubic feet.\nIt always weighs 15 pounds, whatever it holds.',
      Driftglobe: 'A small glass sphere that sheds light on command and can hover 5 feet off the ground.',
    };
    for (const [name, text] of Object.entries(descriptions)) {
      await db.run('UPDATE items SET description = ? WHERE id = ?', [text, item[name]!]);
    }

    const tags: Record<string, string[]> = {
      Longsword: ['martial', 'melee'], Battleaxe: ['martial', 'melee'], Warhammer: ['martial', 'melee'],
      Shortbow: ['ranged', 'simple'], Longbow: ['martial', 'ranged'], 'Light crossbow': ['ranged', 'simple'],
      Dagger: ['melee', 'simple'], Quarterstaff: ['melee', 'simple'],
      'Chain mail': ['heavy'], 'Scale mail': ['medium'], 'Leather armor': ['light'],
    };
    for (const [name, itemTags] of Object.entries(tags)) {
      await setItemTags(ctx, item[name]!, itemTags);
    }

    const stores: [string, string, string, number, [string, number | null][]][] = [
      ['The Rusty Anvil', 'Smithy', 'Steel, mail and plate. Repairs while you wait.', 1,
        [['Longsword', 4], ['Battleaxe', 2], ['Warhammer', 1], ['Chain mail', 1], ['Scale mail', 2], ['Shield', null], ['Smith’s tools', 3]]],
      ['Fletcher’s Rest', 'Bowyer', 'Bows strung fresh each morning.', 1,
        [['Shortbow', 3], ['Longbow', 2], ['Arrows (20)', null], ['Crossbow bolts (20)', null], ['Quiver', 6]]],
      ['Mossbottom Apothecary', 'Alchemist', 'Tinctures, salves and the odd curiosity.', 1,
        [['Potion of Healing', 6], ['Antitoxin', 2], ['Herbalism kit', 2], ['Healer’s kit', 4], ['Alchemist’s fire', 3]]],
      ['The Gilded Curio', 'Oddities', 'Ask nicely and Madame Ferro may show you the back room.', 0,
        [['Bag of Holding', 1], ['Driftglobe', 1], ['Silver locket', 1]]],
    ];
    for (const [name, kind, blurb, open, stock] of stores) {
      const sid = await insert('INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (?, ?, ?, ?, ?, ?)', [campaign, name, kind, blurb, open, now()]);
      for (const [itemName, qty] of stock) {
        // Items without a list price (the magic ones) go on the shelf at 500 gp.
        const price = Number(await db.val('SELECT price_cp FROM items WHERE id = ?', [item[itemName]!])) || 50000;
        await db.run('INSERT INTO store_stock (store_id, item_id, price_cp, quantity) VALUES (?, ?, ?, ?)', [sid, item[itemName]!, price, qty]);
      }
    }

    const packs: Record<string, [string, number, string][]> = {
      bryn: [['Longsword', 1, '+1, “Heartwarden”'], ['Shield', 1, ''], ['Chain mail', 1, 'Equipped'], ['Light crossbow', 1, ''], ['Crossbow bolts (20)', 2, ''], ['Potion of Healing', 3, ''], ['Rations (1 day)', 6, ''], ['Hempen rope (50 ft)', 1, ''], ['Silver locket', 1, 'Found in the crypt']],
      tamsin: [['Shortbow', 1, ''], ['Arrows (20)', 2, ''], ['Leather armor', 1, 'Equipped'], ['Dagger', 2, ''], ['Rations (1 day)', 5, '']],
      oskar: [['Quarterstaff', 1, ''], ['Dagger', 1, ''], ['Potion of Healing', 1, ''], ['Torch', 4, '']],
      wren: [['Dagger', 3, ''], ['Leather armor', 1, 'Equipped'], ['Thieves’ tools', 1, ''], ['Hempen rope (50 ft)', 1, '']],
    };
    for (const [user, rows] of Object.entries(packs)) {
      for (const [itemName, qty, notes] of rows) {
        await addToInventory(ctx, chars[user]!, item[itemName]!, qty, notes);
        await logInventory(ctx, chars[user]!, 'give', { item: { item_id: item[itemName]!, name: itemName }, qty, notes, detail: 'Starting gear' });
      }
    }

    // The second campaign shares the catalog but nothing else.
    const uid = await insert("INSERT INTO users (username, password_hash, role, created_at) VALUES ('sela', ?, 'player', ?)", [playerHash, now()]);
    const sela = await insert(
      'INSERT INTO characters (campaign_id, user_id, name, class_label, coin_cp, carry_capacity, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [winter, uid, 'Sela Morrow', 'Cleric 2', 4500, 150, now()],
    );
    const sid = await insert('INSERT INTO stores (campaign_id, name, kind, blurb, is_open, created_at) VALUES (?, ?, ?, ?, 1, ?)', [
      winter,
      'The Frostgate Market',
      'General goods',
      'Furs, rope and lamp oil. Prices rise with the snow.',
      now(),
    ]);
    for (const itemName of ['Hempen rope (50 ft)', 'Torch', 'Rations (1 day)', 'Healer’s kit']) {
      await db.run('INSERT INTO store_stock (store_id, item_id, price_cp, quantity) VALUES (?, ?, (SELECT price_cp FROM items WHERE id = ?), NULL)', [
        sid,
        item[itemName]!,
        item[itemName]!,
      ]);
    }
    for (const [itemName, qty] of [['Dagger', 1], ['Rations (1 day)', 3]] as const) {
      await addToInventory(ctx, sela, item[itemName]!, qty);
      await logInventory(ctx, sela, 'give', { item: { item_id: item[itemName]!, name: itemName }, qty, detail: 'Starting gear' });
    }
  });
}
