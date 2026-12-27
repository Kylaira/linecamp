# Alerts on your phone or laptop

LineCamp can tell a device when something needs you, even while the page is closed:

- an agent finished the work you gave it,
- an agent is waiting for your answer or your approval,
- an agent failed,
- an agent answered you in a [room](./rooms.md), finished a task there, or failed there.

Tap the alert to open that thread or room.

There is no app to install and no account. Your own server sends each alert to your browser's push service (Google's for Chrome, Mozilla's for Firefox, Apple's for Safari, Microsoft's for Edge on Windows), which hands it to your device. The alert is encrypted so that only your browser can read it. It says which agent, the title of the thread or task, and the name of the room. It carries no messages, code or files. A title can be the first words of what you asked for, because that is how a new thread or task is named.

## What you need

- **An https address for LineCamp.** Browsers allow alerts only over https. The one exception is a browser on the server itself, or one connected [with SSH](./remote-access.md#with-ssh): `http://127.0.0.1:13773` works too.
- **A server that can reach the internet**, to hand alerts to the push services.

The simplest way to get an https address is [Tailscale](./remote-access.md#with-tailscale-recommended): run `linecamp pair --tailscale` on the server. It gives you an address that starts with `https://` and ends in `.ts.net`, with a certificate, that only your own devices can open.

The address from the [home or office network](./remote-access.md#on-your-home-or-office-network) way starts with `http://`, so alerts are not available there. **Settings → General → Alerts on this device** says so instead of showing a switch. Open LineCamp through its https address and turn alerts on there.

## Turn alerts on

Each device and each browser has its own switch. Do this once on every one that should get alerts.

So far alerts have been tried in Chrome and Firefox on a Mac, and in Firefox on Linux. Android and iPhone use the same web standard, but nobody has tried them with LineCamp yet. If one does not work for you, [tell us](https://github.com/kylaira/linecamp/issues).

### On a laptop or desktop (Chrome, Edge or Firefox)

1. Open LineCamp at its https address.
2. Go to **Settings → General → Notifications** and turn on **Alerts on this device**.
3. Your browser asks whether LineCamp may show notifications. Choose **Allow**.
4. Choose **Send a test alert**. It should appear within a few seconds.

Alerts arrive while the browser is running, with the LineCamp tab closed. Most browsers do not deliver them after you quit the browser. If nothing appears, check that your system allows notifications from the browser, and that Do Not Disturb or a Focus is off.

### On an Android phone (Chrome)

1. Install the Tailscale app, sign in to the same account as the server, and connect.
2. Open LineCamp's https address in Chrome. Pair the phone if it asks: run `linecamp pair --tailscale` on the server and scan the code.
3. Go to **Settings → General → Notifications**, turn on **Alerts on this device**, and choose **Allow**.
4. Choose **Send a test alert**.

### On an iPhone or iPad (Safari)

An iPhone gives alerts only to a page you have added to the Home Screen. You need iOS 16.4 or later.

1. Install the Tailscale app, sign in to the same account as the server, and connect.
2. Open LineCamp's https address in **Safari**.
3. Tap **Share**, then **Add to Home Screen**, then **Add**.
4. Close Safari and open **LineCamp** from the Home Screen.
5. The Home Screen icon keeps its own sign-in, so it may ask you to pair. Run `linecamp pair` on the server and paste the **Token** it prints.
6. Go to **Settings → General → Notifications**, turn on **Alerts on this device**, and tap **Allow**.
7. Tap **Send a test alert**.

In a Safari tab the setting says "Not available in a browser tab". That is the sign to do steps 3 and 4.

An alert reaches the phone whether Tailscale is connected or not. Opening the thread it points at needs Tailscale connected.

## Turn alerts off

Turn off **Alerts on this device** on that device. The server forgets where to send them right away.

A device also stops getting alerts when you remove it in **Settings → Sharing & access**, when an owner revokes its access, and when its browser tells the push service it no longer wants them, for example after you clear the site's data.

## Who gets which alert

- Alerts follow what a device may see. A device that cannot open the workspace gets none.
- A device stops getting alerts the moment its access is revoked or it is unpaired.
- While you are looking at LineCamp on a device, that device shows no alert for what you can already see. Your other devices still do. Safari shows it anyway, because Apple requires it.
- A snoozed thread stays quiet, and so does a run you stopped yourself.
- A finished run is announced a few seconds after it ends, so a run that carries straight on does not alert you twice.
- A device that is off or offline gets an alert when it comes back within an hour. Older alerts are dropped, so a phone switched on in the morning is not flooded with last night's.

## These alerts and "Thread notifications"

**Thread notifications**, the setting above this one, plays a sound or shows a notification while LineCamp is open in a tab. **Alerts on this device** also works while it is closed. You can use either or both.

## Troubleshooting

- **The setting says alerts are not available on this address.** The page is open over plain http. Use the https address.
- **The switch turns itself off again.** Notifications are blocked for the site. Allow them in the browser's site settings, then turn alerts on again.
- **The test alert is sent but nothing appears.** The device's own notification settings hide it. Check the browser's entry in the system's notification settings, and Do Not Disturb.
- **Alerts stopped after a while.** Open LineCamp on that device once. It checks its subscription each time it loads and renews it if the browser replaced it. If the switch is off, turn it on again: the server forgets a device whose push service keeps refusing its alerts.
- **The server is behind a firewall.** It has to reach `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com` and `*.notify.windows.com` on port 443.
