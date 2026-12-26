# LineCamp desktop app

The desktop app gives LineCamp its own window on Linux. It has the same rooms, threads and agents as the web page. Work runs on your LineCamp server, so closing the app does not stop an agent.

There is no Mac or Windows app to download yet.

## Install it

You need a 64-bit Intel or AMD computer with a desktop. Get the file from the [newest release](https://github.com/kylaira/linecamp/releases/latest).

On Ubuntu or Debian, download the file that ends in `.deb`. Then run this in the folder it is in:

```sh
sudo apt install ./LineCamp-*-amd64.deb
```

LineCamp (Beta) is then in your list of apps. On another Linux system, download the file that ends in `.AppImage`, allow it to run, and open it. Don't use this file on Ubuntu 24.04 or later: Ubuntu does not let it use the browser sandbox that shields your computer from web pages.

```sh
chmod +x LineCamp-x86_64.AppImage
./LineCamp-x86_64.AppImage
```

`SHA256SUMS-desktop` in the same release holds the checksum of each file. Run `sha256sum --check --ignore-missing SHA256SUMS-desktop` beside your download to compare it.

## Connect it to your server

1. Get a pairing code. If this is the first device on a new server, run `linecamp pair` on the server. The app then becomes its Owner. If you already use LineCamp in a browser, choose **Settings → Sharing & access → Create link** there, or run `linecamp pair --role controller` on the server.
2. Open the app and choose **Connect to server**.
3. Enter the server's address and the code.

The app must be able to reach that address. [Remote access](./remote-access.md) says how. The app remembers the connection and keeps it in your desktop's password store, such as GNOME Keyring or KWallet. If the app says that secure storage is unavailable, install `gnome-keyring`, sign in to your desktop again, and retry. To end it, remove the device under **Settings → Sharing & access** on the server.

The app itself runs no agents at first. To run agents on the computer the app is on, open **Settings → Environments** and turn on the local environment. That computer then has to stay awake while they work.

## Update it

The app looks for a new version on GitHub and tells you when there is one. Nothing is installed until you choose it. The app and the server update separately: see [Updating](./updating.md) for the server.

## Remove it

```sh
sudo apt remove linecamp
```

Delete the AppImage if you used that. Your chats are on the server and stay there.
