import type { Ctx } from '../http/context.js';
import { PLAYER_PASSWORD_MIN } from '../auth/passwords.js';
import { DbError } from '../db/index.js';
import { html } from '../lib/html.js';
import { byteLength } from '../lib/text.js';
import { campaignId, currentCampaign } from '../repo/campaigns.js';
import { addCharacter, characterById, charactersElsewhere, charactersWithLoad, deleteCharacter, linkLogin } from '../repo/characters.js';
import { acceptJoinRequest, declineJoinRequest, joinCode, joinRequestElsewhere, newJoinCode, pendingJoinRequests } from '../repo/joins.js';
import { UserError } from '../lib/errors.js';
import { sharesPurse } from '../repo/purse.js';
import { createLogin, deleteLogin, loginById, setPassword, usernameTaken } from '../repo/users.js';
import { partyRow, partyView } from '../views/dm/party.js';

export { PLAYER_PASSWORD_MIN };

async function campaignName(ctx: Ctx): Promise<string> {
  return (await currentCampaign(ctx))?.name ?? '';
}

export async function dmParty(ctx: Ctx): Promise<void> {
  const campaign = (await currentCampaign(ctx))!;
  const view = partyView(ctx, {
    characters: await charactersWithLoad(ctx),
    shared: await sharesPurse(ctx),
    old: ctx.takeOldInput(),
    joinCode: await joinCode(ctx, campaign),
    joins: await pendingJoinRequests(ctx),
  });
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
  // A player who has a login already, from another campaign, joins this one by asking with its join code.
  const taken = async () =>
    ctx.backWithError(
      '/dm/party',
      (await ctx.db.val("SELECT 1 FROM users WHERE username = ? AND role = 'player'", [username]))
        ? `“${username}” already has a login. Give them this campaign’s join code, and accept their request when it comes.`
        : `The username “${username}” is already taken.`,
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
    await taken();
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
    await taken();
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
    // A login that also plays in another DM's campaign isn't this DM's alone to lock out.
    if ((await charactersElsewhere(ctx, Number(login.id), ctx.user.id)) > 0) {
      ctx.htmxFail(`${login.username} also plays in another DM’s campaign, so only they or the admin can change their password.`);
    }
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

/**
 * Remove a character, their pack going with them. Their login goes too, with a note in the account log, unless it still
 * plays in another campaign or is waiting to hear about joining one.
 */
export async function dmPartyDelete(ctx: Ctx, characterId: number): Promise<void> {
  const char = (await characterById(ctx, characterId)) ?? (await ctx.abort(404, 'No such character.'));
  const campaign = await campaignName(ctx);
  await ctx.db.transaction(async () => {
    await deleteCharacter(ctx, Number(char.id));
    const login = char.user_id ? await loginById(ctx, Number(char.user_id), { role: 'player', lock: true }) : null;
    if (login) {
      const elsewhere = await ctx.db.val(
        "SELECT 1 FROM characters WHERE user_id = ? UNION ALL SELECT 1 FROM join_requests WHERE user_id = ? AND status = 'pending' LIMIT 1",
        [login.id, login.id],
      );
      if (!elsewhere) {
        await deleteLogin(ctx, login, `${char.name} left ${campaign}`);
      }
    }
  });
  ctx.toast(`${char.name} has left the party.`);
  ctx.fragment(html``);
}

/** A new join code, so the old one stops working. */
export async function dmPartyJoinCode(ctx: Ctx): Promise<void> {
  await newJoinCode(ctx, await campaignId(ctx));
  ctx.flash('New join code made. The old one no longer works; requests already sent stay.');
  ctx.redirect('/dm/party');
}

/** Why a request to join can't be answered from here: it's in another of the DM's campaigns, or it's gone. */
async function joinGone(ctx: Ctx, id: number): Promise<never> {
  const elsewhere = await joinRequestElsewhere(ctx, id, ctx.user.id);
  ctx.flash(
    elsewhere !== null
      ? `That request is in ${elsewhere}, but you’ve since switched to ${await campaignName(ctx)}. Switch back to answer it.`
      : 'That request was withdrawn or already answered.',
    'error',
  );
  ctx.redirect('/dm/party');
}

/** Let a player in: they join the party as the character they named, or the name the DM gave it. */
export async function dmJoinAccept(ctx: Ctx, id: number): Promise<void> {
  const name = ctx.postStr('name', 100);
  if (name === '') {
    ctx.flash('Give the character a name.', 'error');
    ctx.redirect('/dm/party');
  }
  const sheet = { name, classLabel: ctx.postStr('class_label', 100), carryCapacity: Math.max(0, ctx.postFloat('carry_capacity', 150)) };
  let joined: Awaited<ReturnType<typeof acceptJoinRequest>>;
  try {
    joined = await ctx.db.transaction(() => acceptJoinRequest(ctx, id, sheet));
  } catch (e) {
    if (e instanceof UserError) await joinGone(ctx, id);
    throw e;
  }
  if (joined.joined) {
    ctx.flash(`${joined.name} (${joined.username}) has joined the party.`);
  } else {
    ctx.flash(`${joined.username} is already in the party as ${joined.name}.`, 'error');
  }
  ctx.redirect('/dm/party');
}

export async function dmJoinDecline(ctx: Ctx, id: number): Promise<void> {
  if (!(await declineJoinRequest(ctx, id))) {
    await joinGone(ctx, id);
  }
  ctx.flash('Request declined. They’ll see that on their Campaigns page.');
  ctx.redirect('/dm/party');
}
