# Beehive Try-On extension

**Try on clothes from any online store, live, with your own camera.**

![A product page with a Try-On button on the photo and the try-on panel open. A woman in the panel is wearing the navy rain jacket from the page.](docs/try-on.jpg)

*Shown on our [demo shop](https://github.com/originlabsim/beehive-demo-shop). The person is AI-generated. The jacket was put on by Beehive; the result was recorded earlier and is played back here.*

The extension adds a **Try-On** button to product photos on the stores you visit. Press it, and the item appears on you in live video. Press another photo to switch. Only you see the buttons; the store doesn't have to do anything.

It works best with clothes, glasses, hats and jewellery, on photos that show one item.

## You need a Beehive key

No buttons appear until you add one. Beehive is in closed beta, by invitation: [join the waitlist](https://www.originlabs.im/waitlist/).

Already invited? Make a key in the [console](https://console.originlabs.im/keys), under **Keys and domains**:

| Key | Works on |
|---|---|
| Secret key, `sk_live_…` | Any store. Keep it to yourself |
| Site key, `pk_live_…` | Only the stores you list on it |

Try-on time is billed to your team's Beehive credit. Testing the key is free.

## Install it

For Chrome 110 or newer. Other browsers built on Chromium, such as Edge and Brave, should work too.

1. Download this repo: **Code**, then **Download ZIP**, and unzip it. Or `git clone https://github.com/originlabsim/beehive-extension`.
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Press **Load unpacked** and pick the **`extension`** folder inside.
4. The settings page opens. Paste your key, press **Save and test**, then **Allow camera**.

<img src="docs/settings.jpg" width="480" alt="The settings page: add your Beehive key, then allow the camera.">

Now open any store and press **Try-On** on a product photo.

## Good to know

- **Switch it off for a site:** click the Beehive icon in the toolbar.
- **Stores that block the camera:** the try-on opens in its own small window instead, and stays there as you press more photos.
- **It pauses by itself** 15 seconds after you leave the tab, or after 5 minutes on the same item, so it doesn't run up your bill.
- **Hold the compare button** to see your normal camera. The camera button saves a photo to your computer.

## If it doesn't work

| You see | Do this |
|---|---|
| No buttons | Click the Beehive icon: it tells you if the key is missing or the site is switched off. Small or very wide photos don't get a button |
| "Beehive doesn't know this key" | Copy it again. A secret key is shown only once, so make a new one if you lost it |
| "Try-On isn't enabled on this website" | You are using a site key. List this store on it, or use a secret key |
| "Camera is blocked" | Open the extension's settings and press **Allow camera** |

## What it can see and what it sends

The extension asks for access to all websites, because it looks for product photos on any store. The looking happens on your computer.

| | |
|---|---|
| **While a try-on is open** | Your camera video, the product photo and the product's name go to Beehive. The video is used to make the try-on and is not recorded |
| **With a site key** | The store's address is sent too, to check it against your key |
| **The rest of the time** | Nothing is sent, and the camera is off |
| **Your key** | Kept on this computer. It isn't synced to your Google account |

A website can't start a try-on by itself: the panel opens the camera only after you press a Try-On button.

## What's inside

| File | |
|---|---|
| [`content.js`](extension/content.js) | Finds product photos, adds the buttons, opens the panel |
| [`panel.js`](extension/panel.js) | Camera, connection to Beehive, the live picture |
| [`background.js`](extension/background.js) | The separate window, and the one-time pass behind each Try-On press |
| [`options.js`](extension/options.js), [`popup.js`](extension/popup.js) | Settings, and the switch for each site |

There is no build step. Change a file, then press the reload arrow on `chrome://extensions`. Run the tests with `node --test`.

Have your own store? It can offer Try-On to every visitor with one line of code: see the [demo shop](https://github.com/originlabsim/beehive-demo-shop).

## Licence

Apache-2.0. Made by [Origin Labs](https://www.originlabs.im), who build [real-time virtual try-on](https://www.originlabs.im/virtual-try-on/) for online stores.
