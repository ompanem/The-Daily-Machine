# The Daily Machine

A game for Reddit where the whole subreddit builds one Rube Goldberg machine together. Each player gets to place one part per day. At midnight UTC the machine runs once and posts the results as a comment. When the marble finally reaches the goal, the level is solved and a new board
starts.

## How it works

The board starts empty. You pick a part (ramp, wall, trampoline, conveyor, or fan), drag it wherever you want, rotate it, and confirm. That's your part for the day. Parts never get removed, so the machine ends up being a pile of decisions from different people and the marble has to deal with all of them.

The nightly comment shows how far the marble got, which part helped the most (the Golden Cog) and which part it died on (the Wrench), with usernames attached.

## How to play

1. Tap BUILD on the post
2. Drag a part from the tray, rotate with the handle, and confirm the selection.
3. TEST RUN simulates the machine as many times as you want.
4. Come back tomorrow for your next part.
5. OFFICIAL replays last night's run.

## Technical notes
Stack is Devvit Web, Phaser, Hono, Redis, and TypeScript. 82 unit tests.  All the art and sound are generated in code, so there are no asset files in the repo.

Physics gives slightly different results on different devices, so the official run is simulated once on the server and everyone plays back the same recording. No two players ever see different runs.

## Planned

Add more parts like a gravity inversion block, portals, etc. so the machines can be more creative.

## Links

- Play it here [https://www.reddit.com/r/TheDailyMachine/]
- App listing at https://developers.reddit.com/apps/the-daily-machine
- Demo video [https://www.youtube.com/watch?v=3ujaHPJmD4Y]

Built solo in 8 days during the submission period for the Reddit Games
with a Hook hackathon, July 2026.
