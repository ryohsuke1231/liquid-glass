import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';
import { BackdropGlass } from '../rendering/backdropGlass.js';
import { ensureGlassAllocated, isActorValid } from '../actors.js';
import { hexToColorArray } from '../animation.js';
import { AdaptiveTextColor, sanitizeColorPreference } from '../contrastSampler.js';
import { connectClicks, PREFERRED_MIN_CONTRAST } from './widgets.js';
import { FIELD_RANGE, DigitsMaker } from './glassText.js';
import { shippedFamily } from './fonts.js';
import { coglContext } from '../shellVersion.js';
import { WorkerProcess } from '../workers/workerProcess.js';
import { chooseOcclusion } from './depthMap.js';
import { WallpaperDepth } from './wallpaperDepth.js';
// The drop shadow's reach (px), a little inside the distance field's.
const SHADOW_REACH = 40;
// New digits are made once the preferences stop changing them; until then
// the digits shown are stretched to the new size.
const FONT_DELAY_MS = 120;
// The date sits this far (px) above the glass digits' outline.
const DATE_GAP = 6;
// The date's font size relative to the clock's digits.
const DATE_SIZE_RATIO = 0.13;
// The weights the date can be set to, as Pango's numbers.
const DATE_WEIGHTS = { Light: 300, Regular: 400, SemiBold: 600, Bold: 700 };
const SIZE_KEYS = ['glass-clock-size', 'glass-clock-stretch', 'glass-clock-height'];

// The [min, max] the schema allows for a number key.
function keyRange(settings, key) {
    const [, range] = settings.settings_schema.get_key(key).get_range().recursiveUnpack();
    return range;
}

function clamp(value, [min, max]) {
    return Math.min(Math.max(value, min), max);
}

/**
 * A large clock whose digits are glass, like the clock on the iPhone's lock
 * screen, with the date above it.
 */
export class GlassClock {
    id = 'clock';
    actor;
    shown = true;
    _env;
    _glass;
    // The date drawn as glass, like the digits, when the settings ask for it.
    _dateGlass;
    // The date drawn as text, or while its glass is being made.
    _date;
    _source;
    _dateSource;
    _dateTexture = null;
    // The font size the date's texture was made at, for stretching it while a new one is made.
    _dateTextureSize = 0;
    // The font the date's texture was made in, so an old one is not shown after a font change.
    _dateTextureFont = '';
    _dateSize = [1, 1];
    _dateInk = [0, 1];
    _dateInkX = [0, 1];
    // The shown part of the date, in the actor's coordinates; null while there is none.
    _dateRect = null;
    // The date text and font the glass was last asked for; '' until then.
    _dateWanted = '';
    _dateText = '';
    _dateToken = 0;
    _dateTimerId = 0;
    // The font, size and shape the digits are made in; null until there is one.
    _font = null;
    // The digits for the time shown and for the next minute, made ahead so the
    // minute changes without the work.
    _prepared = new Map();
    _text = '';
    // The digits' height in the font as it is (px), once known.
    _digitHeight = 0;
    // The font the digits shown were made in, and their field's size.
    _shownFont = null;
    _shownSize = [1, 1];
    // The field's size on screen, and how much it is stretched to get there.
    _fieldSize = [1, 1];
    _fieldScale = [1, 1];
    _size = [1, 1];
    _bounds = [0, 0, 1, 1];
    _sizeChanged = true;
    _timerId = 0;
    _fontTimerId = 0;
    _settingsIds = [];
    _interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
    _interfaceIds = [];
    _adaptive;
    // The wallpaper's depth map while the clock stands behind what is near in it.
    _depth = null;
    // Where the digits were and which map there was when what they hide behind was last worked out.
    _occlusionKey = '';
    _occlusionTexture = null;

    constructor(env) {
        this._env = env;
        this.actor = new St.Widget({ name: 'liquid-glass-desktop-clock', reactive: true });
        this._glass = new BackdropGlass({
            extensionPath: env.path, settings: env.settings, logger: env.logger, owner: 'desktop-clock', shapeTexture: true, underWindows: true,
        });
        this._glass.setPadding(0);
        this._glass.setIsDock(false);
        this._glass.setShadowMaxRadius(SHADOW_REACH);
        this._dateGlass = new BackdropGlass({
            extensionPath: env.path, settings: env.settings, logger: env.logger, owner: 'desktop-clock-date', shapeTexture: true, underWindows: true,
        });
        this._dateGlass.setPadding(0);
        this._dateGlass.setIsDock(false);
        this._dateGlass.setShadowMaxRadius(SHADOW_REACH);
        this._dateGlass.visible = false;
        this._source = new DigitsSource(env.path, env.logger);
        this._dateSource = new DigitsSource(env.path, env.logger, 'the clock date\'s worker');
        this._date = new St.Label({ style_class: 'liquid-glass-clock-date' });
        this.actor.add_child(this._glass);
        this.actor.add_child(this._dateGlass);
        this.actor.add_child(this._date);
        connectClicks(this.actor, () => { }, (x, y) => env.menu(this, x, y));
        this._adaptive = new AdaptiveTextColor(() => [this._date], () => [this._glass], env.logger, 'clock');
        const watch = (key, fn) => this._settingsIds.push(env.settings.connect(`changed::${key}`, fn));
        for (const key of ['glass-clock-font', 'glass-clock-size', 'glass-clock-stretch', 'glass-clock-height', 'glass-clock-tall-style'])
            watch(key, () => {
                this._fitShown();
                this._queueFont();
            });
        watch('glass-clock-format', () => this._tick());
        watch('glass-clock-show-date', () => this._tick());
        watch('glass-clock-date-glass', () => this._tick());
        watch('glass-clock-date-scale', () => this._syncDateSize());
        watch('glass-clock-date-weight', () => {
            this._syncDateLabelStyle();
            this._syncDate();
            this._queueDateFont();
        });
        watch('glass-clock-date-position', () => { this._sizeChanged = true; });
        for (const key of ['tint-color', 'tint-strength', 'blur-radius', 'brightness', 'contrast', 'saturation'])
            watch(`glass-clock-${key}`, () => this._applyMaterial());
        for (const key of ['enable-adaptive-text-color', 'sample-interval-ms', 'adaptive-text-preference'])
            watch(`desktop-widget-${key}`, () => this._syncAdaptive());
        this._interfaceIds.push(this._interfaceSettings.connect('changed::clock-format', () => this._tick()));
        this._interfaceIds.push(this._interfaceSettings.connect('changed::font-name', () => this._queueFont()));
        watch('glass-clock-depth', () => this._syncDepth());
        this._applyMaterial();
        this._syncAdaptive();
        this._syncDepth();
        this._loadFont();
    }

    _syncDepth() {
        const wanted = this._env.settings.get_boolean('glass-clock-depth');
        if (wanted === !!this._depth)
            return;
        if (wanted) {
            this._depth = new WallpaperDepth(this._env.path, this._env.settings, this._env.logger, () => {
                this._occlusionKey = '';
                this._env.relayout();
            });
        }
        else {
            this._depth.destroy();
            this._depth = null;
        }
        this._occlusionKey = '';
        this._env.relayout();
    }

    // Works out what the digits hide behind where they are now, when they moved or the map changed.
    _syncOcclusion() {
        const shown = this._depth?.current ?? null;
        const [gx, gy] = this._glass.get_transformed_position();
        const key = shown ? [gx, gy, ...this._fieldSize, ...this._fieldScale, shown.map.width, shown.monitor.x, shown.monitor.y].join(' ') : 'none';
        if (key === this._occlusionKey && (!shown || shown.texture === this._occlusionTexture))
            return;
        this._occlusionKey = key;
        this._occlusionTexture = shown?.texture ?? null;
        if (!shown) {
            this._glass.setOcclusion(null, [0, 0], [0, 0], 2, false);
            return;
        }
        const { map, monitor } = shown;
        const [rx, ry] = this._fieldScale.map(k => FIELD_RANGE * k);
        const kx = map.width / monitor.width, ky = map.height / monitor.height;
        const occlusion = chooseOcclusion(map, [
            (gx + rx - monitor.x) * kx, (gy + ry - monitor.y) * ky,
            (this._fieldSize[0] - 2 * rx) * kx, (this._fieldSize[1] - 2 * ry) * ky,
        ], shown.subject);
        if (this._env.logger.enabled)
            this._env.logger.log(`[Liquid Glass] The clock stands behind ${[
                occlusion.subject ? 'the subject' : '', occlusion.threshold > 1 ? '' : `depth ${occlusion.threshold.toFixed(3)}`,
            ].filter(Boolean).join(' and ') || 'nothing'}`);
        this._glass.setOcclusion(shown.texture, [this._fieldScale[0] / monitor.width, this._fieldScale[1] / monitor.height], [(gx - monitor.x) / monitor.width, (gy - monitor.y) / monitor.height], occlusion.threshold, occlusion.subject);
    }

    _applyMaterial() {
        const s = this._env.settings;
        for (const g of [this._glass, this._dateGlass]) {
            g.setTintColor(...hexToColorArray(s.get_string('glass-clock-tint-color')));
            g.setTintStrength(s.get_double('glass-clock-tint-strength'));
            g.setBlurRadius(s.get_int('glass-clock-blur-radius'));
            g.setBrightness(s.get_double('glass-clock-brightness'));
            g.setContrast(s.get_double('glass-clock-contrast'));
            g.setSaturation(s.get_double('glass-clock-saturation'));
        }
    }

    _syncAdaptive() {
        const s = this._env.settings;
        if (!s.get_boolean('desktop-widget-enable-adaptive-text-color')) {
            this._adaptive.clear();
            return;
        }
        this._adaptive.start(s.get_int('desktop-widget-sample-interval-ms'), sanitizeColorPreference(s.get_string('desktop-widget-adaptive-text-preference')), PREFERRED_MIN_CONTRAST);
    }

    // The font the digits are cut from: the chosen one, or the interface font in bold.
    _fontDescription() {
        const chosen = this._env.settings.get_string('glass-clock-font').trim();
        if (chosen)
            return chosen;
        const ui = Pango.FontDescription.from_string(this._interfaceSettings.get_string('font-name'));
        return `${ui.get_family() ?? 'Sans'} Bold`;
    }

    // The font the date is cut from: the clock's, at the date's size and weight.
    _dateFontDescription() {
        const name = this._env.settings.get_string('glass-clock-date-weight');
        const weight = DATE_WEIGHTS[name];
        if (!weight)
            return this._fontDescription();
        const base = this._fontDescription();
        // Pango writes "Barlow Light Condensed" for the shipped families, which
        // bundledFontFile() would not find; name the family and weight directly.
        const family = shippedFamily(base);
        if (family)
            return `${family} ${name}`;
        const font = Pango.FontDescription.from_string(base);
        font.set_weight(weight);
        return font.to_string();
    }

    _dateFontSize() {
        const s = this._env.settings;
        return Math.max(11, Math.round(s.get_int('glass-clock-size') * DATE_SIZE_RATIO * s.get_double('glass-clock-date-scale')));
    }

    _dateRequest() {
        return {
            extensionPath: this._env.path, font: this._dateFontDescription(), size: this._dateFontSize(),
            stretch: 1, height: 1, style: 'even', ink: true,
        };
    }

    // The date as glass once there is one, and as text until then or when turned off.
    _syncDate() {
        const s = this._env.settings;
        const show = s.get_boolean('glass-clock-show-date');
        const glass = show && s.get_boolean('glass-clock-date-glass') && !!this._dateTexture &&
            this._dateTextureFont === this._dateFontDescription();
        this._dateGlass.visible = glass;
        this._date.visible = show && !glass;
        this._sizeChanged = true;
    }

    // Scales the label at once and the glass's shape on the next layout; the
    // texture itself is made again once the settings stop changing.
    _syncDateSize() {
        this._syncDateLabelStyle();
        this._sizeChanged = true;
        this._queueDateFont();
    }

    _syncDateLabelStyle() {
        const weight = DATE_WEIGHTS[this._env.settings.get_string('glass-clock-date-weight')];
        this._date.set_style(`font-size: ${this._dateFontSize()}px;${weight ? ` font-weight: ${weight};` : ''}`);
    }

    _queueDateFont() {
        if (this._dateTimerId)
            GLib.Source.remove(this._dateTimerId);
        this._dateTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FONT_DELAY_MS, () => {
            this._dateTimerId = 0;
            this._queueDateGlass();
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueDateGlass() {
        if (!this._env.settings.get_boolean('glass-clock-show-date') ||
            !this._env.settings.get_boolean('glass-clock-date-glass'))
            return;
        const request = { ...this._dateRequest(), text: this._dateText };
        const key = `${request.font}|${request.size}|${request.text}`;
        if (key === this._dateWanted)
            return;
        this._dateWanted = key;
        const token = ++this._dateToken;
        this._dateSource.make(request).then(digits => {
            if (token !== this._dateToken)
                return;
            const texture = Cogl.Texture2D.new_from_data(coglContext(), digits.width, digits.height * 2, Cogl.PixelFormat.RGBA_8888, digits.width * 4, digits.bytes);
            this._dateTexture = texture;
            this._dateTextureSize = request.size;
            this._dateTextureFont = request.font;
            this._dateSize = [digits.width, digits.height];
            this._dateInk = [digits.inkTop, digits.inkBottom];
            this._dateInkX = [digits.inkLeft, digits.inkRight];
            this._dateGlass.set_size(digits.width, digits.height);
            this._dateGlass.setResolution(digits.width, digits.height);
            this._dateGlass.setGlassGeometry(0, 0, digits.width, digits.height);
            this._dateGlass.setShapeTexture(texture, FIELD_RANGE, digits.band);
            this._adaptive.invalidate();
            this._syncDate();
        }).catch(e => {
            if (token !== this._dateToken)
                return;
            // Tried again at the next minute.
            this._dateWanted = '';
            this._dateTexture = null;
            this._dateTextureSize = 0;
            this._dateTextureFont = '';
            if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)))
                this._env.logger.error(`[Liquid Glass] Could not draw the clock's date: ${e}`);
            this._syncDate();
        });
    }

    /** The shown part of the date, stage coordinates, while the date is shown. */
    dateRect() {
        const rect = this._dateRect;
        if (!rect)
            return null;
        const [x, y] = this.actor.get_transformed_position();
        return { x: x + rect[0], y: y + rect[1], width: rect[2], height: rect[3] };
    }

    /** Whether the date is shown. */
    get dateShown() {
        return this._env.settings.get_boolean('glass-clock-show-date');
    }

    get dateScale() {
        return this._env.settings.get_double('glass-clock-date-scale');
    }

    setDateScale(scale) {
        const s = this._env.settings;
        const next = Math.round(clamp(scale, keyRange(s, 'glass-clock-date-scale')) * 1000) / 1000;
        if (next === s.get_double('glass-clock-date-scale'))
            return;
        s.set_double('glass-clock-date-scale', next);
        // Laid out now, so the frame holding the date's center in the same frame sees the new size.
        this._syncDateSize();
        this._layout();
    }

    get dateResized() {
        const s = this._env.settings;
        return !s.get_value('glass-clock-date-scale').equal(s.get_default_value('glass-clock-date-scale'));
    }

    resetDateSize() {
        this._env.settings.reset('glass-clock-date-scale');
    }

    _queueFont() {
        if (this._fontTimerId)
            GLib.Source.remove(this._fontTimerId);
        this._fontTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FONT_DELAY_MS, () => {
            this._fontTimerId = 0;
            this._loadFont();
            return GLib.SOURCE_REMOVE;
        });
    }

    _wantedFont() {
        const s = this._env.settings;
        const style = s.get_string('glass-clock-tall-style') === 'upright' ? 'upright' : 'even';
        return {
            extensionPath: this._env.path, font: this._fontDescription(), size: s.get_int('glass-clock-size'),
            stretch: s.get_double('glass-clock-stretch'), height: s.get_double('glass-clock-height'), style,
        };
    }

    // Stretches the digits shown to about the size the settings ask for, so a
    // change shows at once; the new digits take a while to make.
    _fitShown() {
        const shown = this._shownFont;
        if (!shown)
            return;
        const wanted = this._wantedFont();
        let grow = [1, 1];
        if (wanted.font === shown.font && wanted.style === shown.style) // Only when the font and style (along upright or just stretch) are the same
            grow = [wanted.size * wanted.stretch / (shown.size * shown.stretch), wanted.size * wanted.height / (shown.size * shown.height)];
        // The field's margin for the shadow stays as wide. result = ((width, height) - shadow margin * 2) * scale + shadow margin
        const size = this._shownSize.map((v, i) => Math.max(v - 2 * FIELD_RANGE, 1) * grow[i] + 2 * FIELD_RANGE);
        if (size[0] === this._fieldSize[0] && size[1] === this._fieldSize[1])
            return;
        this._fieldScale = [size[0] / this._shownSize[0], size[1] / this._shownSize[1]];
        this._fieldSize = size;
        // The glass keeps drawing at the resolution of its field, stretched to its size.
        this._glass.set_size(...size);
        this._sizeChanged = true;
    }

    _loadFont() {
        const next = this._wantedFont();
        if (this._font && JSON.stringify(next) === JSON.stringify(this._font))
            return;
        this._font = next;
        this._prepared.clear();
        this._syncDateLabelStyle();
        this._dateWanted = '';
        this._dateToken++;
        this._text = '';
        this._tick();
    }

    /** Whether the digits have a size or width other than the default. */
    get resized() {
        const s = this._env.settings;
        return SIZE_KEYS.some(key => !s.get_value(key).equal(s.get_default_value(key)));
    }

    /**
     * Makes the clock `sx` times as wide and `sy` times as tall, as far as the
     * settings allow: taller alone makes the digits taller with their strokes
     * as thick (see restroke()), wider alone stretches them, and both
     * scale the font.
     */
    resizeBy(sx, sy) {
        const s = this._env.settings;
        if (sx === 1 && this._digitHeight) {
            const added = (sy - 1) * this._bounds[3] / this._digitHeight;
            const height = clamp(s.get_double('glass-clock-height') + added, keyRange(s, 'glass-clock-height'));
            s.set_double('glass-clock-height', Math.round(height * 1000) / 1000);
            this._loadFont();
            return;
        }
        const size = s.get_int('glass-clock-size');
        const newSize = Math.round(clamp(size * sy, keyRange(s, 'glass-clock-size')));
        // The width follows the size too; the stretch makes up the rest.
        const stretch = clamp(s.get_double('glass-clock-stretch') * sx * size / newSize, keyRange(s, 'glass-clock-stretch'));
        s.set_int('glass-clock-size', newSize);
        s.set_double('glass-clock-stretch', Math.round(stretch * 1000) / 1000);
        this._loadFont();
    }

    resetSize() {
        for (const key of SIZE_KEYS)
            this._env.settings.reset(key);
        this._loadFont();
    }

    _timeText(now) {
        const format = this._env.settings.get_string('glass-clock-format');
        const twelve = format === '12h' || (format !== '24h' && this._interfaceSettings.get_string('clock-format') === '12h');
        return now.format(twelve ? '%-I:%M' : '%H:%M') ?? '';
    }

    _tick() {
        if (this._timerId)
            GLib.Source.remove(this._timerId);
        const now = GLib.DateTime.new_now_local();
        this._date.text = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
        this._dateText = this._date.text;
        this._setText(this._timeText(now)); // Set glass clock's text
        this._queueDateGlass();
        this._syncDate();
        const wait = 60 - now.get_seconds() + 0.05;
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(wait * 1000), () => {
            this._timerId = 0;
            this._tick();
            return GLib.SOURCE_REMOVE;
        });
    }

    // The glass for `text` in the current font.
    _glassFor(text) {
        let glass = this._prepared.get(text);
        if (!glass) {
            glass = this._source.make({ ...this._font, text }).then(digits => {
                this._digitHeight = digits.digitHeight;
                const texture = Cogl.Texture2D.new_from_data(coglContext(), digits.width, digits.height * 2, Cogl.PixelFormat.RGBA_8888, digits.width * 4, digits.bytes);
                return { texture, band: digits.band, width: digits.width, height: digits.height };
            });
            glass.catch(() => this._prepared.delete(text));
            this._prepared.set(text, glass);
        }
        return glass;
    }

    async _setText(text) {
        const font = this._font;
        if (text === this._text || !font)
            return;
        this._text = text;
        let glass;
        try {
            glass = await this._glassFor(text);
            if (font !== this._font || text !== this._text)
                return;
        }
        catch (e) {
            // Given up for newer digits.
            if (font !== this._font || text !== this._text)
                return;
            if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)))
                this._env.logger.error(`[Liquid Glass] Could not draw the clock's digits: ${e}`);
            // Tried again at the next minute.
            if (text === this._text)
                this._text = '';
            return;
        }
        const { texture, band, width, height } = glass;
        this._shownFont = font;
        this._shownSize = [width, height];
        this._fieldSize = [width, height];
        this._fieldScale = [1, 1];
        this._glass.set_size(width, height);
        this._glass.setResolution(width, height);
        this._glass.setGlassGeometry(0, 0, width, height);
        this._glass.setShapeTexture(texture, FIELD_RANGE, band);
        this._sizeChanged = true;
        this._adaptive.invalidate();
        for (const key of [...this._prepared.keys()]) {
            if (key !== text)
                this._prepared.delete(key);
        }
        // A failure shows when that minute comes and the digits are made again.
        this._glassFor(this._timeText(GLib.DateTime.new_now_local().add_minutes(1))).catch(() => { });
    }

    // The date above or below the digits; the field's margin is mostly empty,
    // so the label or the date's glass goes into it.
    _layout() {
        const [fw, fh] = this._fieldSize;
        const [rx, ry] = this._fieldScale.map(k => FIELD_RANGE * k); // Scale the margins
        const glassDate = this._dateGlass.visible;
        const above = this._env.settings.get_string('glass-clock-date-position') !== 'below';
        let [dateW, dateH] = [0, 0];
        // The glass is stretched to the size the settings ask for until its new texture is made.
        let [inkTop, inkBottom, inkLeft, inkRight] = [0, 0, 0, 0];
        if (glassDate) {
            const scale = this._dateFontSize() / Math.max(this._dateTextureSize, 1);
            dateW = this._dateSize[0] * scale;
            dateH = this._dateSize[1] * scale;
            [inkTop, inkBottom] = this._dateInk.map(v => v * scale);
            [inkLeft, inkRight] = this._dateInkX.map(v => v * scale);
            this._dateGlass.set_size(dateW, dateH);
        }
        else if (this._date.visible) {
            [, dateH] = this._date.get_preferred_height(-1);
            [, dateW] = this._date.get_preferred_width(-1);
        }
        const width = Math.max(fw, dateW);
        const glassX = Math.round((width - fw) / 2);
        const dateX = Math.round((width - dateW) / 2);
        let glassY, dateY, height;
        if (!glassDate && !this._date.visible) {
            glassY = dateY = 0;
            height = Math.ceil(fh);
        }
        else if (above) {
            // The date's glass is a field around its ink, so the clock moves down by
            // what lies below the date's ink, less the clock's own empty top margin.
            const below = glassDate ? dateH - inkBottom - 1 : dateH;
            glassY = Math.round(Math.max(below + DATE_GAP - ry, 0));
            dateY = Math.round(Math.max(glassY + ry - DATE_GAP - below, 0));
            height = Math.ceil(glassY + fh);
        }
        else {
            glassY = 0;
            dateY = Math.round(Math.max(fh - ry + DATE_GAP - (glassDate ? inkTop : 0), 0));
            height = Math.ceil(Math.max(fh, dateY + dateH));
        }
        this._glass.set_position(glassX, glassY);
        if (glassDate)
            this._dateGlass.set_position(dateX, dateY);
        else
            this._date.set_position(dateX, dateY);
        this._size = [Math.ceil(width), height];
        this.actor.set_size(...this._size);
        this._dateRect = null;
        if (glassDate)
            this._dateRect = [dateX + inkLeft, dateY + inkTop, Math.max(inkRight - inkLeft + 1, 1), Math.max(inkBottom - inkTop + 1, 1)];
        else if (this._date.visible)
            this._dateRect = [dateX, dateY, dateW, dateH];
        let [x0, y0, x1, y1] = [glassX + rx, glassY + ry, glassX + fw - rx, glassY + fh - ry];
        if (this._dateRect) {
            x0 = Math.min(x0, this._dateRect[0]);
            y0 = Math.min(y0, this._dateRect[1]);
            x1 = Math.max(x1, this._dateRect[0] + this._dateRect[2]);
            y1 = Math.max(y1, this._dateRect[1] + this._dateRect[3]);
        }
        this._bounds = [x0, y0, Math.max(x1 - x0, 1), Math.max(y1 - y0, 1)];
    }

    refreshBackdrop(ms) {
        this._glass.keepFresh(ms);
        if (this._dateGlass.visible)
            this._dateGlass.keepFresh(ms);
    }

    size() {
        return this._size;
    }

    bounds() {
        return this._bounds;
    }

    sync() {
        const changed = this._sizeChanged;
        if (changed) {
            this._sizeChanged = false;
            this._layout();
        }
        if (this.actor.mapped) {
            ensureGlassAllocated(this._glass);
            this._syncOcclusion();
            this._glass.syncSources();
            if (this._dateGlass.visible) {
                ensureGlassAllocated(this._dateGlass);
                this._dateGlass.syncSources();
            }
        }
        return changed;
    }

    destroy() {
        if (this._timerId)
            GLib.Source.remove(this._timerId);
        if (this._fontTimerId)
            GLib.Source.remove(this._fontTimerId);
        if (this._dateTimerId)
            GLib.Source.remove(this._dateTimerId);
        this._timerId = this._fontTimerId = this._dateTimerId = 0;
        for (const id of this._settingsIds)
            this._env.settings.disconnect(id);
        for (const id of this._interfaceIds)
            this._interfaceSettings.disconnect(id);
        this._settingsIds = [];
        this._interfaceIds = [];
        this._adaptive.clear();
        this._depth?.destroy();
        this._depth = null;
        this._occlusionTexture = null;
        this._dateToken++;
        this._source.destroy();
        this._dateSource.destroy();
        this._font = null;
        this._shownFont = null;
        this._prepared.clear();
        this._dateTexture = null;
        this._dateTextureSize = 0;
        this._dateTextureFont = '';
        this._dateRect = null;
        this._glass.cleanup();
        this._dateGlass.cleanup();
        if (isActorValid(this.actor))
            this.actor.destroy();
    }
}

// Where the glass clock gets its digits from: a worker process
// (digitsWorker.js) that makes them while the shell goes on drawing, started
// on first use. Where gjs cannot be found or the worker keeps failing, they
// are made in the shell instead, a step at a time.
export class DigitsSource {
    _logger;
    _worker;
    _local = null;
    _cancellable = new Gio.Cancellable();

    constructor(extensionPath, _logger, name = 'clock\'s worker') {
        this._logger = _logger;
        this._worker = new WorkerProcess(`${extensionPath}/dist/workers/digitsWorker.js`, name, _logger);
    }

    /** Rejects when the digits cannot be made. */
    async make(request) {
        if (!this._local && !this._worker.available) {
            this._logger.log('[Liquid Glass] The clock\'s digits are made in the shell');
            this._local = new DigitsMaker();
        }
        if (this._local)
            return this._local.make(request);
        const message = await this._worker.request(request);
        const file = Gio.File.new_for_path(message.path);
        try {
            const bytes = await new Promise((resolve, reject) => {
                file.load_contents_async(this._cancellable, (_f, res) => {
                    try {
                        resolve(file.load_contents_finish(res)[1]);
                    }
                    catch (e) {
                        reject(e);
                    }
                });
            });
            return {
                bytes, width: message.width, height: message.height, band: message.band, digitHeight: message.digitHeight,
                inkTop: message.inkTop, inkBottom: message.inkBottom, inkLeft: message.inkLeft, inkRight: message.inkRight,
            };
        }
        finally {
            file.delete_async(GLib.PRIORITY_DEFAULT, null, (_f, res) => {
                // Throws a GError when the file is already gone; nothing is left behind then.
                try {
                    file.delete_finish(res);
                }
                catch {
                }
            });
        }
    }

    destroy() {
        this._cancellable.cancel();
        this._worker.destroy();
        this._local?.destroy();
        this._local = null;
    }
}
