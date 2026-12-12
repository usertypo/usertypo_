# Keyclash / Type Fighter — Game idea

This document records the game idea and the decisions made while developing it. Updated 12 December 2026.

## The idea

A browser fighting game inspired by the energy of Tekken, where typing controls the fight. Two friends pick pixel characters and battle online. Typing speed and accuracy determine who gains the advantage. The game should feel like a fight, with clear weapon actions and knockdowns, while staying simple to play with a keyboard.

The main interaction is now **one action for each correct letter**, rather than waiting until a whole word is submitted. The player with the higher current WPM lands damage on the opponent. Both players can keep typing while animations play.

## How a player enters the game

1. Open a black, minimal minigames homepage inspired by the supplied reference.
2. See Tile Type, Tug of Type, Type Shooter, and Type Fighter. The first three are currently coming-soon cards.
3. Click Type Fighter to open its fighting-game title menu.
4. Choose practice against the computer or a private battle with a friend.
5. Choose a character before entering the arena.
6. Show a VS intro with both selected characters, their names, and the stage name. Use the supplied One Piexel screenshots as the visual direction for portrait placement and the split composition.
7. Show the 3, 2, 1 countdown, then begin fighting in a full-window arena, requesting browser full screen where supported.

Keep the match free of the bottom control strip. Escape returns to character selection; browser full screen may consume the first Escape. The result screen also provides a return button. Keep typing responsive after focus or screen-size changes.

The title menu includes online play, versus computer, controls, options, a local player profile, and the battle log. Keep the established fonts; the previously requested global pixel-font conversion was removed.

## Typing and combat

- Display one word at a time above the player's character. Keep the prompt simple: the word itself, without extra boxes or instructions around it.
- Correct letters change color and trigger immediate character feedback. Mistakes are visible and break the clean streak.
- **Space changes to the next word.** The word must not change automatically when its final letter is typed. Space can also skip an unfinished word; skipping breaks the clean streak.
- Backspace corrects mistakes. Already accepted correct letters cannot be deleted and typed repeatedly to gain extra attacks.
- Use many different words. The current implementation shuffles over 400 unique words without repeats within a round, including a randomized first word.
- Compare both players' current WPM. A correct letter lands damage when its player is faster; equal WPM does not deal damage. Show both WPM values near the health bars.
- Keep attacks readable. Each action needs a visible wind-up, weapon extension, and recovery. Rapid letters must not repeatedly cut off the current animation.
- Use the full supplied action set: quick strikes, thrusts, sweeps, overhead strikes, launchers, finishers, guard reactions, and knockdowns with recovery.
- Characters must stand on the same ground plane. Only deliberate attack lifts and knockback should take them off the ground.
- At full EX, Enter immediately interrupts the current action and starts a protected 1.3-second special. The opponent cannot attack or counter with EX during this sequence. Typing continues to count, but neither fighter queues normal attacks during EX. Gaban uses the two supplied EX axe-slash poses in order, then both fighters recover and normal combat resumes.
- Getting hit must not lock the typing input.

## Current balance defaults

These are the current implementation values and can be adjusted as the fight is refined:

| Rule | Current value |
| --- | --- |
| Match | Best of three; first to two round wins |
| Health | 100 per player each round |
| Round duration | 60 seconds |
| Current WPM | Correct letters over the most recent five seconds, with a one-second minimum at round start |
| Quick strike | 1 damage on a leading letter |
| Thrust | Every sixth clean letter; 2 damage |
| Sweep | Every twelfth clean letter; 2 damage |
| Overhead | Every sixteenth clean letter; 2 damage |
| Launcher | Every twenty-fourth clean letter; 3 damage |
| Finisher | Charge with 40 correct letters; fire while leading for 6 damage |
| Draw | Equal health at timeout or a double knockout replays the round |

Special moves take priority where streak milestones overlap. Characters currently share the same combat statistics; their weapons, poses, colors, and effects give them different identities.

## Characters and action direction

Use the character artwork supplied in the Desktop `Pixel Characters` folder, including newly added action and knockdown images. Preserve the original files and import game-ready textures separately.

The current roster is male-only: Kurapika, Scythe Warrior, Gaban, Chainsaw Fighter, and Spiked Club Fighter. Maki, Mikasa, Mitsuri, and Yoo Mira have been removed from selection and gameplay.

The latest action-design focus is these four characters:

| Character | Action identity |
| --- | --- |
| Scythe Warrior | Broad crescent cuts, low reaping sweeps, and rising scythe attacks |
| Gaban | Alternating red and green axe strikes, paired swings, and heavy cleaves |
| Chainsaw Fighter | Chainsaw arms, motor rushes, jagged trails, and shredding strikes |
| Spiked Club Fighter | Clearly extended club swings, heavy slams, impact bursts, and knockdowns |

Use all available poses and make the weapon movement easy to recognize. Extra effects should support the pose rather than cover the character.

## Multiplayer direction

Players create a private room, share an invitation or room code, choose characters, and both mark themselves ready. The same typing and damage rules apply to practice and friend battles.

Use React, TypeScript, and Vite for the website; Phaser for the arena; and a Node.js Colyseus server with WebSockets for connecting players. Show local typing and action feedback immediately, then let the server validate ordered inputs and confirm WPM, damage, health, and round results. Actual network delay still exists, so the aim is responsive feedback and consistent shared outcomes.

Friend matches need a reachable running server. A temporary tunnel is a development connection, not permanent hosting. Keep a short reconnection window and support rematches. Multiplayer checks are currently deferred at the user's request; current iteration work is focused on typing and character actions.

## Storage and project delivery

Use local storage for now. No database or Supabase project is connected. Keep the player profile, chosen character, sound setting, and practice history in the browser; the arena server can save its match records locally.

Keep the complete source and character assets in this project folder and push updates to the private GitHub repository `karthik2365/gamejam`. The delivery requests also include a Desktop copy of the complete source.

## What to refine next

Continue tuning the readability and rhythm of each character's attacks through practice play. Keep the word prompt uncluttered, preserve the current fonts, and prefer varied words. Permanent server hosting and database-backed accounts remain future decisions.
