# LineCamp desktop app

The desktop app gives LineCamp its own window on a Mac or on Linux. It has the same rooms, threads and agents as the web page. Work runs on your LineCamp server, so closing the app does not stop an agent.

There is no Windows app to download yet.

## Install it on a Mac

You need a Mac with an Apple chip (M1 or newer) and macOS 13 or later. The app does not run on Intel Macs.

1. Download the file that ends in `.dmg` from the [newest release](https://github.com/kylaira/linecamp/releases/latest).
2. Open it and drag **LineCamp (Beta)** to **Applications**.
3. Open the app from **Applications**.

Kylaira LLC signs the app and Apple has checked it for harmful software. macOS may ask if LineCamp can find devices on your local network. Allow it if your server is at home or at work.

## Install it on Linux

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

The app must be able to reach that address. [Remote access](./remote-access.md) says how. The app remembers the connection and locks it with a key in your computer's password store: the keychain on a Mac, or GNOME Keyring or KWallet on Linux. If the app on Linux says that secure storage is unavailable, install `gnome-keyring`, sign in to your desktop again, and retry. To end it, remove the device under **Settings → Sharing & access** on the server.

The app itself runs no agents at first. To run agents on the computer the app is on, open **Settings → Environments** and turn on the local environment. That computer then has to stay awake while they work.

## Update it

The app looks for a new version on GitHub and tells you when there is one. Nothing is installed until you choose it. The app and the server update separately: see [Updating](./updating.md) for the server.

## Remove it

On a Mac, quit the app and move it from **Applications** to the Trash. On Ubuntu or Debian, run:

```sh
sudo apt remove linecamp
```

Delete the AppImage if you used that. Your chats are on the server and stay there.
