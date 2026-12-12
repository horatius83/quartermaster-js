import type { Ctx } from '../http/context.js';
import { DbError } from '../db/index.js';
import { html } from '../lib/html.js';
import { byteLength } from '../lib/text.js';
import { campaignId, currentCampaign } from '../repo/campaigns.js';
import { addCharacter, characterById, charactersWithLoad, deleteCharacter, linkLogin } from '../repo/characters.js';
import { sharesPurse } from '../repo/purse.js';
import { createLogin, deleteLogin, loginById, setPassword, usernameTaken } from '../repo/users.js';
import { partyRow, partyView } from '../views/dm/party.js';

/** Players' passwords are set by their DM, and can be shorter than staff ones. */
export const PLAYER_PASSWORD_MIN = 6;

async function campaignName(ctx: Ctx): Promise<string> {
  return (await currentCampaign(ctx))?.name ?? '';
}

export async function dmParty(ctx: Ctx): Promise<void> {
  const view = partyView(ctx, { characters: await charactersWithLoad(ctx), shared: await sharesPurse(ctx), old: ctx.takeOldInput() });
  await ctx.page(view, 'Party & logins', 'party');
}

export async function dmPartyCreate(ctx: Ctx): Promise<void> {
  const name = ctx.postStr('name', 100);
  const classLabel = ctx.postStr('class_label', 100);
  const username = ctx.postStr('username', 50);
  const password = ctx.postedString('password');
  const capacity = ctx.postFloat('carry_capacity', 150);

  // What a failed submit brings back. Never the password; a taken username is left out where it's the problem.
  const keep = ['name', 'class_label', 'carry_capacity', 'username'];
  const taken = () =>
    ctx.backWithError(
      '/dm/party',
      `The username “${username}” is already taken.`,
      keep.filter((k) => k !== 'username'),
    );

  if (name === '') {
    ctx.backWithError('/dm/party', 'Give the character a name.', keep);
  }
  if (username !== '' && byteLength(password) < PLAYER_PASSWORD_MIN) {
    ctx.backWithError('/dm/party', `Player passwords need at least ${PLAYER_PASSWORD_MIN} characters.`, keep);
  }
  // A quick check saves hashing a password for a name we already know is taken; the unique key below still has the
  // final say when two submits race for the same username.
  if (username !== '' && (await usernameTaken(ctx, username))) {
    taken();
  }

  const campaign = await campaignName(ctx);
  const id = await campaignId(ctx);
  try {
    await ctx.db.transaction(async () => {
      let userId: number | null = null;
      if (username !== '') {
        userId = await createLogin(ctx, username, password, 'player', `Player for ${name} in ${campaign}`);
      }
      await addCharacter(ctx, { campaignId: id, userId, name, classLabel, carryCapacity: Math.max(0, capacity) });
    });
  } catch (e) {
    if (!(e instanceof DbError) || username === '' || !(await usernameTaken(ctx, username))) {
      throw e;
    }
    taken();
  }

  ctx.flash(`${name} has joined the party.`);
  ctx.redirect('/dm/party');
}

/** Thrown inside the transaction when another submit gave the character a login first; rolls back the new login. */
class AlreadyLinked extends Error {}

/** Reset a player's password, or give a character with no login one. Answers with the character's row. */
export async function dmPartyPassword(ctx: Ctx, characterId: number): Promise<void> {
  const char = (await characterById(ctx, characterId)) ?? (await ctx.abort(404, 'No such character.'));
  const username = ctx.postStr('username', 50);
  const password = ctx.postedString('password');

  if (byteLength(password) < PLAYER_PASSWORD_MIN) {
    ctx.htmxFail(`Passwords need at least ${PLAYER_PASSWORD_MIN} characters.`);
  }

  if (char.user_id) {
    const login =
      (await loginById(ctx, Number(char.user_id))) ??
      ctx.htmxFail(`${char.name}’s login was just deleted. Reload the page to give them a new one.`);
    await ctx.db.transaction(() => setPassword(ctx, login, password, `Reset by their DM, for ${char.name}`));
    ctx.toast(`Password updated for ${char.name}.`);
  } else {
    if (username === '') {
      ctx.htmxFail('Enter a username for this player.');
    }
    if (await usernameTaken(ctx, username)) {
      ctx.htmxFail(`The username “${username}” is already taken.`);
    }
    const campaign = await campaignName(ctx);
    try {
      await ctx.db.transaction(async () => {
        const userId = await createLogin(ctx, username, password, 'player', `Player for ${char.name} in ${campaign}`);
        // Only link a character that still has no login, so a second submit racing this one can't leave the first
        // login behind with no character.
        if (!(await linkLogin(ctx, Number(char.id), userId))) {
          throw new AlreadyLinked();
        }
      });
      ctx.toast(`Login created for ${char.name}.`);
    } catch (e) {
      if (e instanceof AlreadyLinked) {
        // Show the row as it is now, with the login the other submit made.
        ctx.toast(`${char.name} already has a login. Use the form to reset its password.`, 'error');
      } else if (e instanceof DbError && (await usernameTaken(ctx, username))) {
        // Someone claimed the name between the check above and the insert.
        ctx.htmxFail(`The username “${username}” is already taken.`);
      } else {
        throw e;
      }
    }
  }

  const row = (await charactersWithLoad(ctx)).find((c) => Number(c.id) === characterId) ?? (await ctx.abort(404, 'No such character.'));
  ctx.fragment(partyRow(ctx, row, await sharesPurse(ctx)));
}

/** Remove a character, their pack going with them. Their login goes too; the account log keeps a note. */
export async function dmPartyDelete(ctx: Ctx, characterId: number): Promise<void> {
  const char = (await characterById(ctx, characterId)) ?? (await ctx.abort(404, 'No such character.'));
  const campaign = await campaignName(ctx);
  await ctx.db.transaction(async () => {
    await deleteCharacter(ctx, Number(char.id));
    const login = char.user_id ? await loginById(ctx, Number(char.user_id), { role: 'player' }) : null;
    if (login) {
      await deleteLogin(ctx, login, `${char.name} left ${campaign}`);
    }
  });
  ctx.toast(`${char.name} has left the party.`);
  ctx.fragment(html``);
}
