# Stop rules for agents that work at night

If an agent ships something while you sleep, tell it when to stop, not only what to do. Copy these rules into the instructions it reads and change the list to fit your project. We use a version of them for LineCamp's own nightly releases.

## When to stop

Do not publish when:

- a test fails and you don't know why
- a database change looks unsafe
- something would send data out
- the screens look wrong
- a private name shows up

Leave the night's work on its own branch, say what is wrong, and stop. A skipped night costs nothing. The next one picks it up.

Never make a check weaker, skip a test or edit the release scripts to get a release out.

## In the message the agent gets every night

- Read the rules file first and follow it exactly.
- You have my OK for exactly this: (say what it may publish, and where). Nothing else goes public.
- Do not weaken a check or skip a test to get a release out.
- When in doubt, do not publish. Leave the work where it is, say what is wrong, and stop.

These rules are instructions, not a lock. Give the agent only the access the job needs, and see [Permission modes](./permission-modes.md).

## Check the timer too

- Look at when the job last ran, not only at whether it is switched on.
- If something holds or skips the job, it should say so where you will see it.
