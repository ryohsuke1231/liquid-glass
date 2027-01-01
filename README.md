# Liquid Glass for GNOME Shell

![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)
![GNOME Shell](https://img.shields.io/badge/GNOME-46%20%E2%80%93%2051-green.svg)

A GNOME Shell Extension that replicates the "Liquid Glass" UI concept using shaders on your desktop.

> [!NOTE]
> **Disclaimer:** This is an unofficial, community-driven fan project and is not affiliated with, endorsed by, or connected to Apple Inc. in any way.

I love the look of Apple's Liquid Glass, but since I don't own any Apple products (I use an Android smartphone and a Linux computer), I wanted a way to see it on my desktop every day. So, I decided to build it myself.

> **Are you a developer?** If you'd like to use this glass effect in your own GTK 4 / libadwaita app, take a look at [glass-lib](https://github.com/ryohsuke1231/glass-lib).


## Demo

> Unless noted otherwise, the screenshots use the [MacTahoe GTK theme](https://github.com/vinceliuice/MacTahoe-gtk-theme) (Dark) by vinceliuice, which is not bundled and has to be installed separately. It pairs really nicely with the glass, and it's what I use every day.

![Liquid Glass Overview Screenshot](assets/whole.png)

<p>
  <img src="assets/topbar-one-pill.png" alt="Top bar, one pill" width="49%">
  <img src="assets/topbar-three-pills.png" alt="Top bar, three pills" width="49%">
</p>
<p>
  <img src="assets/dock.png" alt="Dash to Dock" width="49%">
  <img src="assets/dock-glass-icons.png" alt="Dash to Dock with glass icons" width="49%">
</p>
<p>
  <img src="assets/calendar.png" alt="Calendar menu" width="49%">
  <img src="assets/calendar-morphing.gif" alt="Calendar menu growing from its button" width="49%">
</p>
<p>
  <img src="assets/qs-adwaita-toggles.png" alt="Quick Settings, individual buttons, Adwaita" width="49%">
  <img src="assets/quicksettings-mactahoe.png" alt="Quick Settings, individual buttons, MacTahoe" width="49%">
</p>
<p>
  <img src="assets/notification.png" alt="Notifications" width="49%">
  <img src="assets/osd.png" alt="OSD" width="49%">
</p>
<p>
  <img src="assets/clock.png" alt="Glass clock" width="49%">
  <img src="assets/widgets.png" alt="Desktop widgets" width="49%">
</p>

More: [Quick Settings as one sheet](assets/qs-adwaita-whole.png), [application windows](assets/windows.png),
[desktop menu](assets/desktopmenu.png), [a top bar menu](assets/topbarmenu-kiwimenu.png) (the menu comes from
[Kiwi Menu](https://github.com/kem-a/kiwi-menu) by kem-a; Liquid Glass only provides the glass).


## Installation (GNOME Extension)

Liquid Glass supports **GNOME Shell 46 to 51** (for example Ubuntu 24.04 LTS, Debian 13 and current Fedora releases). It is developed and used daily on GNOME 50; the other versions are tested in containers.

> [!IMPORTANT]
> This extension is **not yet available on [extensions.gnome.org](https://extensions.gnome.org)**. It has been submitted, but is still unreviewed, so for now it has to be installed manually using one of the methods below.

### Option 1: Quick Install (Terminal)
Copy and paste this one-liner to clone and install it immediately:

```bash
git clone https://github.com/ryohsuke1231/liquid-glass.git && \
mkdir -p ~/.local/share/gnome-shell/extensions/ && \
cp -r liquid-glass/liquid-glass@thinkingcoding1231.gmail.com ~/.local/share/gnome-shell/extensions/
```

### Option 2: Manual Install
1. Clone this repository: `git clone https://github.com/ryohsuke1231/liquid-glass.git`
2. Open the `liquid-glass` folder.
3. Copy the **entire `liquid-glass@thinkingcoding1231.gmail.com` folder** to:
   `~/.local/share/gnome-shell/extensions/`
4. **Restart GNOME Shell**:
   - **Wayland**: Log out and log back in.
   - **X11**: Press `Alt` + `F2`, type `r`, and hit `Enter`.
5. Enable **Liquid Glass** in the "Extensions" app or Extension Manager.

### If you use Blur my Shell
[Blur my Shell](https://github.com/aunetx/blur-my-shell) blurs the same menus, top bar and dock that Liquid Glass puts glass on. With both, menus get a dark box inside the glass and the top bar's pills can disappear. Turn on **Rendering → Compatibility → Override Blur my Shell** in the Liquid Glass preferences, or run:

```bash
dconf write /org/gnome/shell/extensions/liquid-glass/blur-my-shell-override true
```

It turns Blur my Shell's blur off only where there is glass ([details](docs/features.md#using-it-with-blur-my-shell)).


## Features

Glass can be turned on and off for each surface on the **Effects** page; the **Advanced** view (Appearance → Settings) tunes each one on its own. [Features and settings](docs/features.md) describes all of them in detail.

- **Top bar** — one pill, three pills behind its groups of buttons, or a centered pill the bar shrinks to; also on the top bars other extensions add on further monitors. Off by default.
- **Dock** — behind Dash to Dock / Ubuntu Dock or [Dhruva](https://github.com/narkagni/dhruva); Dash to Dock can also take the top bar's buttons in.
- **Application icons** — icons in the dock, the launcher and the app grid redrawn as glass plates under a one-color symbol, as in macOS 26. Off by default.
- **Menus** — the calendar and the other top bar menus (other extensions' included), which grow out of their button, and the desktop's right-click menu.
- **Quick Settings** — one sheet behind the whole menu, or each toggle as its own piece of glass.
- **Notifications and OSDs** — with text that changes color to stay readable on what is behind it.
- **Application windows** — glass behind the windows of chosen applications, or of all but excluded ones.
- **Desktop** — a glass clock, weather, calendar and media widgets, a launcher, and glass that follows the sky. The clock and the launcher are on by default.


## The WebGL/Three.js Prototype (The Lab)

Before writing the GNOME implementation in GJS/Clutter, I built a standalone WebGL prototype using Three.js to perfect the math, shaders, and real-time tuning.

![Three.js Prototype Preview](assets/image.png)

You can run the web prototype locally:
```bash
cd prototypes/sandbox-threejs
npm install
npm run dev
```


## Development & AI Usage

This project is written in TypeScript and compiled to GJS. To build it:

```bash
cd liquid-glass@thinkingcoding1231.gmail.com
npm install
npm run build
```

The [source layout and test instructions](docs/architecture.md) describe module ownership and renderer lifecycle constraints.

A significant part of this codebase was written with the help of AI coding assistants, primarily **Claude (Anthropic)**, used for implementation, shader debugging, and refactoring. The design, the shader math, the architecture decisions, and all of the testing on real hardware are mine, and every change is reviewed before it lands.


## Roadmap

<details>
<summary>Done</summary>

- [x] Perfect the WebGL/Three.js Prototype
- [x] Port GLSL shaders to GNOME Shell
- [x] Apply Liquid Glass to Top Panel Menus
- [x] Extend glass to more panel menus (keyboard layout, Vitals, desktop right-click menu)
- [x] Add Dash to Dock support
- [x] Add Notifications support
- [x] Add Settings Feature
- [x] Add Simple and Advanced preference views
- [x] Add Adaptive Text Coloring
- [x] Add Quick Settings support (Background mode)
- [x] Add Quick Settings Toggle mode (per-toggle glass)
- [x] Add OSD support
- [x] Add Application Window support (originally by [@hoshizora-chi](https://github.com/hoshizora-chi))
- [x] Add window blacklist with a visual window picker
- [x] Match the lens and edge to macOS 27
- [x] Improve performance (blur reuse, region-limited blur, reading the backdrop from the stage)
- [x] Support GNOME 51
- [x] Support GNOME 46, 47, 48 and 49
- [x] Continuous corners, refraction-proportional color separation and backdrop-colored highlights
- [x] Add ArcMenu support
- [x] Add top bar glass (one pill or three pills)
- [x] Grow menus out of their top bar button
- [x] Add a glass clock, desktop widgets (weather, up next, now playing) and a search launcher
- [x] Move and resize the clock and the widgets from their right-click menu
- [x] Tall clock digits that grow along their upright strokes, with smoother glass on glyph corners and curves
- [x] Ship four condensed clock fonts, and give every desktop item a Position menu
- [x] Menus that grow out of their button as in liquid-dom, with their items seen through the glass; tall clock digits that keep their stroke width
- [x] Sound bars on the Now playing widget; menus that grow as one drop of glass; tall clock digits that grow evenly
- [x] Make the clock's digits in a process of their own so the shell never stalls for them
- [x] Snapping guides for moving the clock and the widgets
- [x] Move, stretch and scale the clock with the arrow keys while its frame is shown
- [x] Glass application icons in the dock and the launcher (tinted, mono, clear)
- [x] Glass application icons in the app grid
- [x] Pin launcher results, with a page of pinned items, and work out arithmetic in the launcher
- [x] Export and import the settings, set the launcher's size and its pinned icons' size, scroll its results, mark applications that are not installed, and keep desktop widgets in a stack when their content changes
- [x] Outline for the glass of each element, and settings that fold away under their switch in the advanced preferences
- [x] Add Dhruva dock support, an opening animation for Quick Settings' Individual buttons mode, and an override for Blur my Shell's blur where there is glass
- [x] Centered top bar pill that shrinks the bar to its buttons
- [x] The clock and the widgets slide with their workspace when switching, and can be kept to the first workspace
- [x] The glass clock can stand behind what is near in the wallpaper (a ridge, a building, the subject), analysed locally in GJS
- [x] Ship Space Grotesk as a clock font, and draw the date as glass in the clock's font
- [x] Set the date's size, weight and place above or below the digits, and resize it about its center from its menu
- [x] Top bar and dock that grow out of the screen edge, and menus, notifications and popups that grow out of them
- [x] Top bar in the dock: the top bar's buttons sit in Dash to Dock, left and right of the apps, and the bar is hidden
- [x] Choose which icons the quick settings button shows
- [x] The dock's app names grow out of its glass, and window previews on hover
- [x] Experimental: the glass follows the sky (sun-lit edge, sky-colored tint, clouds, a drop-shaped lens in rain, frost in snow), and an inward lens

</details>

### Next
- [ ] Publish to extensions.gnome.org
- [ ] glass-lib: a glass library for apps

## License

MIT. See [LICENSE](LICENSE).