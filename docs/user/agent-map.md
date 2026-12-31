# Agent map

The agent map shows every thread that is working, waiting for you or finished, with each helper drawn under the thread that started it. Open it from the map icon at the bottom of the sidebar, or run **Open agent map** from `Cmd/Ctrl+K`.

## Read the map

- **Waiting for you**: the agent needs an approval, has a question, or stopped on a failure or a usage limit.
- **Done, to review**: the agent finished and you have not opened the thread since.
- **Working**: the agent is running. A parent that waits on its helpers also counts as working.
- **Idle**: nothing is going on. Idle threads are hidden until you turn on **Show idle**.

Threads you have to act on come first, then finished work, then work under way. Select a box to open its thread.

## Act from the map

- **Review request** shows an approval's details and lets you approve or decline without leaving the map.
- **Mark seen** clears a finished or failed thread from the map. With **Show idle** on, **Mark unread** brings it back.
- The bars at the bottom show how much of each provider's limits is left. Select them to open [Usage](./usage.md).

## See which files each agent changed

Select the file icon on a box to list the files that agent and every helper below it changed. The list keeps up while they work. Files are grouped by folder, and an agent with many files starts with its folders closed.

- A file that more than one agent changed says who else changed it.
- A terminal icon, or **by command** on the phone, means the agent wrote the file with a shell command, such as `sed -i` or `>`, and not with its edit tool.
- **Also changed in the folder** lists files that Git saw change during a turn but that are in no agent's list. A script may have written them, or someone else working in the same folder. It needs a project in Git and fills in when a turn ends.

A file that a script wrote can be missing from an agent's list, and so can one whose name the shell filled in. In a project without Git, such a file is not listed at all.

## What the map leaves out

- Archived threads, and settled threads once nothing in their family is active.
- Finished helpers, once their parent stops working. Open the parent thread to see all of its [subagents](./subagents.md).
- Forks. A fork is its own conversation, so it has its own box.

To hide the sidebar icon on a device, turn it off in **Settings → General → Navigation entries**. To give the map a shortcut, bind `agentMap.open` in [keybindings](./keybindings.md).
