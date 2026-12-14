/*
 * Clock Weather - web version for iPhone (and anything else with a browser).
 * Port of the Android app: split-flap clock, weather row, forecast screen,
 * settings, and a red/amber night look.
 *
 * Written in plain ES5 so it runs on older Safari (iOS 12 on iPhone 6).
 */
(function () {
  'use strict';

  // ------------------------------------------------------------- storage

  var KEY_SETTINGS = 'cw.settings.v1';
  var KEY_WEATHER = 'cw.weather.v1';
  var RETRY_AFTER_FAILURE = 5 * 60 * 1000;

  var NIGHT_NORMAL = 0;
  var NIGHT_RED = 1;
  var NIGHT_AMBER = 2;

  var DEFAULTS = {
    locationName: 'Crossville, Tennessee',
    latitude: 35.9542,
    longitude: -85.0314,
    dayLevel: 100,      // Picture level in the daytime, percent.
    nightLevel: 35,     // Picture level at night, percent.
    nightColor: NIGHT_RED,
    nightStart: 22,
    nightEnd: 6,
    refreshMinutes: 30,
    use24Hour: false,
    celsius: false,
    previewNightUntil: 0,
    clockExpanded: false
  };

  var memoryStore = {};

  function readStore(key) {
    try {
      var value = window.localStorage.getItem(key);
      return value === null ? null : JSON.parse(value);
    } catch (e) {
      return memoryStore.hasOwnProperty(key) ? memoryStore[key] : null;
    }
  }

  function writeStore(key, value) {
    memoryStore[key] = value;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
      // Private browsing or a sandboxed preview: keep it in memory only.
    }
  }

  function loadSettings() {
    var saved = readStore(KEY_SETTINGS) || {};
    var s = {};
    for (var k in DEFAULTS) {
      if (DEFAULTS.hasOwnProperty(k)) {
        s[k] = saved.hasOwnProperty(k) ? saved[k] : DEFAULTS[k];
      }
    }
    return s;
  }

  var settings = loadSettings();
  var clockExpanded = !!settings.clockExpanded;

  function saveSettings() {
    writeStore(KEY_SETTINGS, settings);
  }

  var weatherState = readStore(KEY_WEATHER) || {
    json: null, key: '', savedAt: 0, lastOk: false, lastAttemptAt: 0, lastError: ''
  };

  function saveWeatherState() {
    writeStore(KEY_WEATHER, weatherState);
  }

  function weatherKey() {
    return 'v3,' + Number(settings.latitude).toFixed(4) + ','
      + Number(settings.longitude).toFixed(4) + ',' + (settings.celsius ? 'C' : 'F');
  }

  // ---------------------------------------------------------------- time

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  /** UTC offset of the chosen location, from the last forecast. */
  function locationOffsetSeconds() {
    var w = currentWeather();
    if (w && typeof w.offset === 'number') {
      return w.offset;
    }
    return -new Date().getTimezoneOffset() * 60; // Phone's own time zone.
  }

  /** Wall-clock time at the chosen location. */
  function localParts(timestamp) {
    var d = new Date(timestamp + locationOffsetSeconds() * 1000);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds()
    };
  }

  function clockText(parts) {
    if (settings.use24Hour) {
      return { text: pad2(parts.hour) + ':' + pad2(parts.minute), suffix: '' };
    }
    var h = parts.hour % 12;
    if (h === 0) h = 12;
    return { text: pad2(h) + ':' + pad2(parts.minute), suffix: parts.hour < 12 ? 'AM' : 'PM' };
  }

  function hourMinuteLabel(hour, minute) {
    if (settings.use24Hour) {
      return pad2(hour) + ':' + pad2(minute);
    }
    var h = hour % 12;
    if (h === 0) h = 12;
    return h + ':' + pad2(minute) + ' ' + (hour < 12 ? 'AM' : 'PM');
  }

  function hourLabel(hour) {
    if (settings.use24Hour) {
      return pad2(hour) + ':00';
    }
    if (hour === 0) return '12 AM';
    if (hour === 12) return '12 PM';
    return hour < 12 ? hour + ' AM' : (hour - 12) + ' PM';
  }

  /** "2026-12-03T21:00" -> {year, month, day, hour, minute}. */
  function parseIso(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso || '');
    if (!m) return null;
    return {
      year: +m[1], month: +m[2], day: +m[3],
      hour: m[4] ? +m[4] : 0, minute: m[5] ? +m[5] : 0
    };
  }

  var DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function dayName(p) {
    return DAY_NAMES[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  }

  function isNightHour(hour) {
    var start = settings.nightStart;
    var end = settings.nightEnd;
    if (start === end) return false;
    if (start < end) return hour >= start && hour < end;
    return hour >= start || hour < end;
  }

  function isNightNow() {
    var now = Date.now();
    if (now < settings.previewNightUntil) return true;
    return isNightHour(localParts(now).hour);
  }

  // --------------------------------------------------------------- color

  /*
   * Every color goes through here, so the night look covers everything:
   * at night the picture is dimmed and turned red or amber.
   */
  var night = false;

  function col(r, g, b, a) {
    var k;
    if (night) {
      k = Math.max(0.05, Math.min(1, settings.nightLevel / 100));
      var y = (0.299 * r + 0.587 * g + 0.114 * b) * k;
      if (settings.nightColor === NIGHT_RED) {
        r = y; g = 0; b = 0;
      } else if (settings.nightColor === NIGHT_AMBER) {
        r = y; g = y * 0.5; b = 0;
      } else {
        r *= k; g *= k; b *= k;
      }
    } else {
      k = Math.max(0.2, Math.min(1, settings.dayLevel / 100));
      r *= k; g *= k; b *= k;
    }
    return 'rgba(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ','
      + (a === undefined ? 1 : a) + ')';
  }

  // -------------------------------------------------------------- canvas

  var canvas = document.getElementById('screen');
  var ctx = canvas.getContext('2d');
  var W = 0;
  var H = 0;

  var DIGIT_FONT = '"FlapDigits", "Roboto Condensed", "HelveticaNeue-CondensedBold", "Arial Narrow", sans-serif';
  var TEXT_FONT = '-apple-system, "Helvetica Neue", Roboto, Arial, sans-serif';

  function font(size, weight, family) {
    return (weight || 'normal') + ' ' + Math.max(1, size).toFixed(1) + 'px ' + (family || TEXT_FONT);
  }

  function resize() {
    var stage = document.getElementById('stage');
    var style = window.getComputedStyle(stage);
    var w = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    var h = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    var dpr = window.devicePixelRatio || 1;

    W = Math.max(1, w);
    H = Math.max(1, h);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function circle(cx, cy, r) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function line(x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function text(value, x, y, size, color, align, weight) {
    ctx.font = font(size, weight);
    ctx.fillStyle = color;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(value, x, y);
  }

  function textWidth(value, size, weight, family) {
    ctx.font = font(size, weight, family);
    return ctx.measureText(value).width;
  }

  // ------------------------------------------------------- split-flap cards

  var SHADOW = 0.025;   // Shadow below each card, fraction of card height.
  // Roboto Condensed metrics, as fractions of font size.
  var ASCENT = 0.928;
  var DESCENT = 0.244;

  function drawCard(ch, left, top, width, height) {
    var scale = width / 135;
    var radius = 10 * scale;
    var middle = top + height / 2;

    // Shadow.
    ctx.fillStyle = col(0, 0, 0);
    roundRect(left, top + height * SHADOW, width, height, radius);
    ctx.fill();

    // Upper flap.
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, width, height / 2);
    ctx.clip();
    ctx.fillStyle = col(40, 43, 48);
    roundRect(left, top, width, height, radius);
    ctx.fill();
    ctx.restore();

    // Lower flap, slightly darker.
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, middle, width, height / 2);
    ctx.clip();
    ctx.fillStyle = col(29, 32, 37);
    roundRect(left, top, width, height, radius);
    ctx.fill();
    ctx.restore();

    // Character, sized to fill the card.
    if (ch !== ' ') {
      var size = height * 0.95;
      var glyphWidth = Math.max(1, textWidth(ch, size, 'bold', DIGIT_FONT));
      var glyphHeight = (ASCENT + DESCENT) * size;
      var fit = Math.min(1, width * 0.90 / glyphWidth, height * 0.92 / glyphHeight);
      size *= fit;

      ctx.font = font(size, 'bold', DIGIT_FONT);
      ctx.fillStyle = col(240, 238, 225);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(ch, left + width / 2, middle + (ASCENT - DESCENT) / 2 * size);
    }

    // Seam across the middle.
    ctx.fillStyle = col(8, 9, 12);
    ctx.fillRect(left, middle - 1.7 * scale, width, 3.4 * scale);

    // Highlight under the seam.
    ctx.strokeStyle = col(65, 68, 73);
    ctx.lineWidth = Math.max(0.5, scale);
    line(left + radius, middle + 2.2 * scale, left + width - radius, middle + 2.2 * scale);

    // Hinges.
    ctx.fillStyle = col(12, 14, 17);
    ctx.fillRect(left, middle - 7 * scale, 5 * scale, 14 * scale);
    ctx.fillRect(left + width - 5 * scale, middle - 7 * scale, 5 * scale, 14 * scale);
  }

  function drawColon(cx, cy, cardHeight) {
    ctx.fillStyle = col(195, 197, 190);
    var r = cardHeight * 0.03;
    var offset = cardHeight * 0.15;
    circle(cx, cy - offset, r);
    circle(cx, cy + offset, r);
  }

  function drawSlash(cx, cy, cardHeight) {
    ctx.strokeStyle = col(195, 197, 190);
    ctx.lineWidth = cardHeight * 0.035;
    ctx.lineCap = 'round';
    var half = cardHeight * 0.22;
    line(cx + half * 0.35, cy - half, cx - half * 0.35, cy + half);
    ctx.lineCap = 'butt';
  }

  /**
   * A row of cards that fills the box, like the Android SplitFlapView.
   * ':' and '/' are narrow separators. Returns nothing.
   */
  var GAP = 0.07;
  var SEPARATOR = 0.30;
  var MAX_ASPECT = 0.75;
  var MIN_ASPECT = 0.55;
  var SUFFIX_SIZE = 0.17;

  function drawFlapRow(value, suffix, boxLeft, boxTop, boxWidth, boxHeight) {
    var units = 0;
    var previous = false;
    var i, c;

    for (i = 0; i < value.length; i++) {
      c = value.charAt(i);
      if (c === ':' || c === '/') {
        units += SEPARATOR;
        previous = false;
      } else {
        units += previous ? 1 + GAP : 1;
        previous = true;
      }
    }

    var sRate = suffix ? (0.06 + textWidth(suffix, 100 * SUFFIX_SIZE, 'bold') / 100) : 0;
    var cardHeight = Math.min(boxHeight / (1 + SHADOW), boxWidth / (MIN_ASPECT * units + sRate));
    var cardWidth = Math.min(cardHeight * MAX_ASPECT,
      Math.max(cardHeight * MIN_ASPECT, (boxWidth - cardHeight * sRate) / units));
    if (cardWidth <= 0 || cardHeight <= 0) return;

    var total = cardWidth * units + cardHeight * sRate;
    var x = boxLeft + (boxWidth - total) / 2;
    var top = boxTop + (boxHeight - cardHeight * (1 + SHADOW)) / 2;
    var cy = top + cardHeight / 2;
    previous = false;

    for (i = 0; i < value.length; i++) {
      c = value.charAt(i);
      var sep = cardWidth * SEPARATOR;
      if (c === ':') {
        drawColon(x + sep / 2, cy, cardHeight);
        x += sep;
        previous = false;
      } else if (c === '/') {
        drawSlash(x + sep / 2, cy, cardHeight);
        x += sep;
        previous = false;
      } else {
        if (previous) x += cardWidth * GAP;
        drawCard(c, x, top, cardWidth, cardHeight);
        x += cardWidth;
        previous = true;
      }
    }

    if (suffix) {
      text(suffix, x + cardHeight * 0.06, top + cardHeight * 0.94,
        cardHeight * SUFFIX_SIZE, col(180, 185, 190), 'left', 'bold');
    }
  }

  /**
   * Draws the time squares filling the entire window without AM/PM.
   * In landscape: all 4 cards + colon fill the window horizontally & vertically.
   * In portrait: 2 rows (hours on top, minutes on bottom) fill the window.
   */
  function drawExpandedClock(clockTextStr, boxLeft, boxTop, boxWidth, boxHeight, portrait) {
    if (portrait) {
      // 2 rows: Hours on top, Minutes on bottom.
      var hours = clockTextStr.substring(0, 2);
      var minutes = clockTextStr.substring(3, 5);
      var gap = 0.04;
      var rowUnits = 2 + gap;
      var rowGap = Math.max(8, boxHeight * 0.03);
      var rowBoxH = (boxHeight - rowGap) / 2;

      var cardH = Math.min(rowBoxH / (1 + SHADOW), (boxWidth / rowUnits) / 0.40);
      var cardW = Math.min(cardH * 0.85, boxWidth / rowUnits);
      cardH = Math.min(rowBoxH / (1 + SHADOW), cardW / 0.40);

      var totalRowW = cardW * rowUnits;
      var totalH = cardH * (1 + SHADOW) * 2 + rowGap;
      var x = boxLeft + (boxWidth - totalRowW) / 2;
      var top1 = boxTop + (boxHeight - totalH) / 2;
      var top2 = top1 + cardH * (1 + SHADOW) + rowGap;

      drawCard(hours.charAt(0), x, top1, cardW, cardH);
      drawCard(hours.charAt(1), x + cardW * (1 + gap), top1, cardW, cardH);
      drawCard(minutes.charAt(0), x, top2, cardW, cardH);
      drawCard(minutes.charAt(1), x + cardW * (1 + gap), top2, cardW, cardH);
    } else {
      // Landscape: 4 cards + colon in 1 row filling the window.
      var gapL = 0.035;
      var sepL = 0.20;
      var unitsL = 4 + 3 * gapL + sepL;
      var minAspect = 0.36;
      var maxAspect = 0.85;

      var cardHL = Math.min(boxHeight / (1 + SHADOW), (boxWidth / unitsL) / minAspect);
      var cardWL = Math.min(cardHL * maxAspect, boxWidth / unitsL);
      cardHL = Math.min(boxHeight / (1 + SHADOW), cardWL / minAspect);

      var totalWL = cardWL * unitsL;
      var xL = boxLeft + (boxWidth - totalWL) / 2;
      var topL = boxTop + (boxHeight - cardHL * (1 + SHADOW)) / 2;
      var cyL = topL + cardHL / 2;
      var prev = false;

      for (var i = 0; i < clockTextStr.length; i++) {
        var c = clockTextStr.charAt(i);
        var sep = cardWL * sepL;
        if (c === ':') {
          drawColon(xL + sep / 2, cyL, cardHL);
          xL += sep;
          prev = false;
        } else {
          if (prev) xL += cardWL * gapL;
          drawCard(c, xL, topL, cardWL, cardHL);
          xL += cardWL;
          prev = true;
        }
      }
    }
  }

  // ---------------------------------------------------------- weather icons

  var ICON_NONE = 0, ICON_CLEAR = 1, ICON_PARTLY = 2, ICON_CLOUDY = 3, ICON_FOG = 4,
    ICON_RAIN = 5, ICON_FREEZING = 6, ICON_SNOW = 7, ICON_THUNDER = 8,
    ICON_CLEAR_NIGHT = 9, ICON_PARTLY_NIGHT = 10;

  function iconFor(code, isDay) {
    var t;
    if (code === null || code === undefined || code < 0) t = ICON_NONE;
    else if (code <= 1) t = ICON_CLEAR;
    else if (code === 2) t = ICON_PARTLY;
    else if (code === 3) t = ICON_CLOUDY;
    else if (code === 45 || code === 48) t = ICON_FOG;
    else if (code === 56 || code === 57 || code === 66 || code === 67) t = ICON_FREEZING;
    else if ((code >= 51 && code <= 65) || (code >= 80 && code <= 82)) t = ICON_RAIN;
    else if ((code >= 71 && code <= 77) || code === 85 || code === 86) t = ICON_SNOW;
    else if (code >= 95) t = ICON_THUNDER;
    else t = ICON_CLOUDY;

    if (isDay === false && t === ICON_CLEAR) return ICON_CLEAR_NIGHT;
    if (isDay === false && t === ICON_PARTLY) return ICON_PARTLY_NIGHT;
    return t;
  }

  function sun(cx, cy, r, size) {
    ctx.fillStyle = col(255, 200, 60);
    circle(cx, cy, r);
    ctx.strokeStyle = col(255, 200, 60);
    ctx.lineWidth = size * 0.035;
    ctx.lineCap = 'round';
    for (var i = 0; i < 8; i++) {
      var a = Math.PI / 4 * i;
      line(cx + Math.cos(a) * r * 1.35, cy + Math.sin(a) * r * 1.35,
        cx + Math.cos(a) * r * 1.85, cy + Math.sin(a) * r * 1.85);
    }
    ctx.lineCap = 'butt';
  }

  function moon(cx, cy, r) {
    // Crescent: a full circle with an offset circle cut out (even-odd style).
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = col(225, 228, 200);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.arc(cx + r * 0.45, cy - r * 0.3, r * 0.85, 0, Math.PI * 2, true);
    ctx.fill();
    ctx.restore();
  }

  function cloud(left, top, size, r, g, b) {
    ctx.fillStyle = col(r, g, b);
    circle(left + size * 0.36, top + size * 0.56, size * 0.17);
    circle(left + size * 0.55, top + size * 0.47, size * 0.22);
    circle(left + size * 0.73, top + size * 0.59, size * 0.15);
    roundRect(left + size * 0.2, top + size * 0.56, size * 0.68, size * 0.18, size * 0.09);
    ctx.fill();
  }

  function drops(left, top, size) {
    ctx.strokeStyle = col(90, 160, 255);
    ctx.lineWidth = size * 0.04;
    ctx.lineCap = 'round';
    for (var i = 0; i < 3; i++) {
      var x = left + size * (0.35 + i * 0.17);
      line(x, top + size * 0.70, x - size * 0.06, top + size * 0.88);
    }
    ctx.lineCap = 'butt';
  }

  function flakes(left, top, size, count) {
    ctx.fillStyle = col(235, 240, 248);
    for (var i = 0; i < count; i++) {
      circle(left + size * (0.33 + i * 0.17), top + size * (i % 2 === 0 ? 0.76 : 0.86),
        size * 0.035);
    }
  }

  function bolt(left, top, size) {
    ctx.fillStyle = col(255, 200, 60);
    var pts = [[0.56, 0.58], [0.42, 0.78], [0.52, 0.78], [0.44, 0.96],
      [0.64, 0.72], [0.54, 0.72], [0.62, 0.58]];
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      var x = left + size * pts[i][0];
      var y = top + size * pts[i][1];
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
  }

  function drawIcon(type, left, top, size) {
    switch (type) {
      case ICON_CLEAR:
        sun(left + size * 0.5, top + size * 0.5, size * 0.22, size);
        break;
      case ICON_PARTLY:
        sun(left + size * 0.38, top + size * 0.36, size * 0.16, size);
        cloud(left, top + size * 0.12, size, 190, 196, 204);
        break;
      case ICON_CLEAR_NIGHT:
        moon(left + size * 0.5, top + size * 0.5, size * 0.28);
        break;
      case ICON_PARTLY_NIGHT:
        moon(left + size * 0.4, top + size * 0.34, size * 0.2);
        cloud(left, top + size * 0.12, size, 190, 196, 204);
        break;
      case ICON_CLOUDY:
        cloud(left, top, size, 190, 196, 204);
        break;
      case ICON_FOG:
        cloud(left, top - size * 0.12, size, 130, 138, 150);
        ctx.fillStyle = col(190, 196, 204);
        for (var i = 0; i < 3; i++) {
          roundRect(left + size * (0.15 + i * 0.05), top + size * (0.70 + i * 0.1),
            size * (0.70 - i * 0.1), size * 0.045, size * 0.02);
          ctx.fill();
        }
        break;
      case ICON_RAIN:
      case ICON_FREEZING:
        cloud(left, top - size * 0.12, size, 130, 138, 150);
        drops(left, top, size);
        if (type === ICON_FREEZING) flakes(left + size * 0.12, top, size, 2);
        break;
      case ICON_SNOW:
        cloud(left, top - size * 0.12, size, 130, 138, 150);
        flakes(left, top, size, 3);
        break;
      case ICON_THUNDER:
        cloud(left, top - size * 0.12, size, 130, 138, 150);
        bolt(left, top, size);
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------- weather

  var parsedCache = { json: null, data: null };

  /** Reads the Open-Meteo response. Returns null if required parts are missing. */
  function parseWeather(json) {
    try {
      var d = JSON.parse(json);
      var c = d.current;
      var daily = d.daily;
      var w = {
        temperature: Math.round(c.temperature_2m),
        currentCode: c.weather_code,
        dailyCode: daily.weather_code[0],
        high: Math.round(daily.temperature_2m_max[0]),
        low: Math.round(daily.temperature_2m_min[0]),
        precipitation: daily.precipitation_probability_max[0],
        offset: typeof d.utc_offset_seconds === 'number' ? d.utc_offset_seconds : null,
        hasDetails: false
      };
      if (isNaN(w.temperature) || isNaN(w.high) || isNaN(w.low)) return null;

      try {
        w.feelsLike = Math.round(c.apparent_temperature);
        w.humidity = c.relative_humidity_2m;
        w.windSpeed = Math.round(c.wind_speed_10m);
        w.windDirection = c.wind_direction_10m;
        w.isDay = c.is_day === 1;
        w.currentTime = c.time;
        w.sunrise = daily.sunrise[0];
        w.sunset = daily.sunset[0];

        w.days = [];
        for (var i = 0; i < daily.time.length; i++) {
          w.days.push({
            date: daily.time[i],
            code: daily.weather_code[i],
            high: Math.round(daily.temperature_2m_max[i]),
            low: Math.round(daily.temperature_2m_min[i]),
            precipitation: daily.precipitation_probability_max[i]
          });
        }

        var h = d.hourly;
        var currentHour = String(c.time).substring(0, 13);
        var start = 0;
        while (start < h.time.length && h.time[start] < currentHour) start++;
        w.hours = [];
        for (var j = start; j < h.time.length && w.hours.length < 12; j++) {
          w.hours.push({
            time: h.time[j],
            temperature: Math.round(h.temperature_2m[j]),
            code: h.weather_code[j],
            precipitation: h.precipitation_probability[j],
            isDay: h.is_day[j] === 1
          });
        }
        w.hasDetails = w.days.length > 0 && w.hours.length > 0;
      } catch (e2) {
        w.hasDetails = false;
      }
      return w;
    } catch (e) {
      return null;
    }
  }

  function currentWeather() {
    if (!weatherState.json || weatherState.key !== weatherKey()) return null;
    if (parsedCache.json !== weatherState.json) {
      parsedCache.json = weatherState.json;
      parsedCache.data = parseWeather(weatherState.json);
    }
    return parsedCache.data;
  }

  function weatherUrl() {
    return 'https://api.open-meteo.com/v1/forecast'
      + '?latitude=' + Number(settings.latitude).toFixed(4)
      + '&longitude=' + Number(settings.longitude).toFixed(4)
      + '&current=temperature_2m,weather_code,apparent_temperature,'
      + 'relative_humidity_2m,wind_speed_10m,wind_direction_10m,is_day'
      + '&hourly=temperature_2m,weather_code,precipitation_probability,is_day'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min,'
      + 'precipitation_probability_max,sunrise,sunset'
      + '&temperature_unit=' + (settings.celsius ? 'celsius' : 'fahrenheit')
      + '&wind_speed_unit=' + (settings.celsius ? 'kmh' : 'mph')
      + '&timezone=auto'
      + '&forecast_days=7';
  }

  function getJson(url, done) {
    var xhr = new XMLHttpRequest();
    var finished = false;
    function finish(error, body) {
      if (finished) return;
      finished = true;
      done(error, body);
    }
    try {
      xhr.open('GET', url, true);
      xhr.timeout = 20000;
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) finish(null, xhr.responseText);
        else finish('Server answered ' + xhr.status, null);
      };
      xhr.onerror = function () { finish('No connection', null); };
      xhr.ontimeout = function () { finish('Timed out', null); };
      xhr.send();
    } catch (e) {
      finish(String(e && e.message ? e.message : e), null);
    }
  }

  var fetching = false;

  function fetchWeather() {
    if (fetching) return;
    fetching = true;
    weatherState.lastAttemptAt = Date.now();
    var requestKey = weatherKey();

    getJson(weatherUrl(), function (error, body) {
      fetching = false;
      if (requestKey !== weatherKey()) {
        // Location or unit changed while this was loading.
        fetchWeather();
        return;
      }
      if (!error && body && parseWeather(body)) {
        weatherState.json = body;
        weatherState.key = requestKey;
        weatherState.savedAt = Date.now();
        weatherState.lastOk = true;
        weatherState.lastError = '';
      } else {
        weatherState.lastOk = false;
        weatherState.lastError = error || 'Unexpected response';
      }
      saveWeatherState();
      draw();
      if (settingsOpen) updateStatus();
    });
  }

  function maybeFetchWeather() {
    var now = Date.now();
    var hasData = currentWeather() !== null;
    var due;
    if (!hasData) {
      due = now - weatherState.lastAttemptAt >= (weatherState.lastOk ? 0 : 60 * 1000);
    } else if (weatherState.lastOk) {
      due = now - weatherState.savedAt >= settings.refreshMinutes * 60 * 1000;
    } else {
      due = now - weatherState.lastAttemptAt >= RETRY_AFTER_FAILURE;
    }
    if (due) fetchWeather();
  }

  // ---------------------------------------------------------- clock screen

  var screen = 'clock';           // 'clock' or 'forecast'
  var iconBox = null;             // Touch area of the weather icon.
  var clockBox = null;            // Touch area of the clock.

  // Weather row, designed at this nominal size and scaled to fit.
  var CARD_W = 135, CARD_H = 220, CARD_GAP = 10, HIGH_LOW_SIZE = 50, DEGREE_SIZE = 95,
    DOT = 26, ICON = 210, SEP = 60, MIN_MIDDLE_GAP = 50;

  function cardsWidth(value) {
    var total = 0;
    var previous = false;
    for (var i = 0; i < value.length; i++) {
      var c = value.charAt(i);
      if (c === '/' || c === ':') {
        total += SEP;
        previous = false;
      } else {
        total += previous ? CARD_GAP + CARD_W : CARD_W;
        previous = true;
      }
    }
    return total;
  }

  function drawCards(value, x, top, s) {
    var cw = CARD_W * s;
    var ch = CARD_H * s;
    var cy = top + ch / 2;
    var previous = false;
    for (var i = 0; i < value.length; i++) {
      var c = value.charAt(i);
      if (c === '/') {
        drawSlash(x + SEP * s / 2, cy, ch);
        x += SEP * s;
        previous = false;
      } else if (c === ':') {
        drawColon(x + SEP * s / 2, cy, ch);
        x += SEP * s;
        previous = false;
      } else {
        if (previous) x += CARD_GAP * s;
        drawCard(c, x, top, cw, ch);
        x += cw;
        previous = true;
      }
    }
    return x;
  }

  /** Width of the temperature group (dot through icon) at nominal size. */
  function weatherGroupWidth(w) {
    var temp = w ? String(w.temperature) : '--';
    var high = 'H ' + (w ? w.high : '--') + '\u00b0';
    var low = 'L ' + (w ? w.low : '--') + '\u00b0';
    var hl = Math.max(textWidth(high, HIGH_LOW_SIZE), textWidth(low, HIGH_LOW_SIZE));
    var deg = textWidth('\u00b0', DEGREE_SIZE);
    return {
      width: DOT + hl + 28 + cardsWidth(temp) + 6 + deg + 26 + ICON,
      hl: hl, deg: deg, temp: temp, high: high, low: low
    };
  }

  /** Draws the temperature group with its left edge at x. */
  function drawWeatherGroup(w, g, x, top, s, dotTop) {
    var cy = top + CARD_H * s / 2;
    var ok = w !== null && weatherState.lastOk;

    // Status dot.
    var r = DOT * s / 2;
    ctx.fillStyle = ok ? col(60, 200, 90) : col(230, 60, 55);
    circle(x + r, dotTop + r, r);

    // High and low.
    var right = x + DOT * s + g.hl * s;
    text(g.high, right, cy - 14 * s, HIGH_LOW_SIZE * s, col(240, 240, 235), 'right');
    text(g.low, right, cy + 52 * s, HIGH_LOW_SIZE * s, col(160, 168, 178), 'right');

    // Temperature cards and degree sign.
    x = drawCards(g.temp, right + 28 * s, top, s);
    x += 6 * s;
    text('\u00b0', x, top + 80 * s, DEGREE_SIZE * s, col(220, 222, 215), 'left');
    x += g.deg * s + 26 * s;

    // Today's icon. The touch area is a bit bigger than the icon.
    var iconTop = top + (CARD_H - ICON) * s / 2;
    drawIcon(w ? iconFor(w.dailyCode) : ICON_NONE, x, iconTop, ICON * s);
    var pad = 30 * s;
    iconBox = { x: x - pad, y: iconTop - pad, w: ICON * s + pad * 2, h: ICON * s + pad * 2 };
  }

  function drawClockScreen() {
    var now = Date.now();
    var parts = localParts(now);
    var clock = clockText(parts);
    var date = pad2(parts.month) + '/' + pad2(parts.day);
    var w = currentWeather();
    var g = weatherGroupWidth(w);
    var portrait = H > W * 1.1;

    var padX = clockExpanded ? Math.max(4, W * 0.01) : Math.max(8, W * 0.015);
    var padY = clockExpanded ? Math.max(4, H * 0.01) : Math.max(6, H * 0.015);
    var innerW = W - padX * 2;
    var innerH = H - padY * 2;

    if (clockExpanded) {
      drawExpandedClock(clock.text, padX, padY, innerW, innerH, portrait);
      clockBox = { x: 0, y: 0, w: W, h: H };
      iconBox = null;
      return;
    }

    if (!portrait) {
      // Landscape: clock on top, weather row below (same as the tablet).
      var dividerSpace = 13;
      var clockH = (innerH - dividerSpace) * 0.63;
      var rowH = innerH - dividerSpace - clockH;

      clockBox = { x: 0, y: 0, w: W, h: padY + clockH + 6 };
      drawFlapRow(clock.text, clock.suffix, padX, padY, innerW, clockH);

      ctx.fillStyle = col(45, 50, 58);
      ctx.fillRect(padX + 16, padY + clockH + 6, innerW - 32, 1);

      var rowTop = padY + clockH + dividerSpace;
      var nominalW = g.width + MIN_MIDDLE_GAP + cardsWidth(date);
      var nominalH = CARD_H * (1 + SHADOW);
      var s = Math.min(innerW / nominalW, rowH / nominalH);
      var top = rowTop + (rowH - nominalH * s) / 2;

      drawWeatherGroup(w, g, padX, top, s, rowTop);
      drawCards(date, padX + innerW - cardsWidth(date) * s, top, s);
    } else {
      // Portrait: clock, then the weather group, then the date.
      var clockHP = innerH * 0.40;
      clockBox = { x: 0, y: 0, w: W, h: padY + clockHP + 6 };
      drawFlapRow(clock.text, clock.suffix, padX, padY, innerW, clockHP);

      ctx.fillStyle = col(45, 50, 58);
      ctx.fillRect(padX + 16, padY + clockHP + 6, innerW - 32, 1);

      var restTop = padY + clockHP + 13;
      var restH = innerH - clockHP - 13;
      var nominalHP = CARD_H * (1 + SHADOW);
      var sp = Math.min(innerW / g.width, (restH * 0.5) / nominalHP,
        innerW / cardsWidth(date));
      sp = Math.min(sp, innerW / (cardsWidth(date) * 1.0));

      var groupLeft = padX + (innerW - g.width * sp) / 2;
      var groupTop = restTop + (restH * 0.5 - nominalHP * sp) / 2;
      drawWeatherGroup(w, g, groupLeft, groupTop, sp, restTop);

      var dateTop = restTop + restH * 0.5 + (restH * 0.5 - nominalHP * sp) / 2;
      drawCards(date, padX + (innerW - cardsWidth(date) * sp) / 2, dateTop, sp);
    }
  }

  // ------------------------------------------------------- forecast screen

  var PRIMARY = [240, 240, 235], SECONDARY = [175, 182, 190], MUTED = [110, 120, 132],
    ACCENT = [120, 180, 255], RAIN = [110, 170, 255], CARD = [24, 27, 33];

  function c3(rgb) {
    return col(rgb[0], rgb[1], rgb[2]);
  }

  function pct(value) {
    return value === null || value === undefined ? '--' : value + '%';
  }

  function compass(deg) {
    var points = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
      'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return points[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
  }

  function describe(code) {
    switch (code) {
      case 0: return 'Clear';
      case 1: return 'Mostly clear';
      case 2: return 'Partly cloudy';
      case 3: return 'Overcast';
      case 45: case 48: return 'Fog';
      case 51: case 53: case 55: return 'Drizzle';
      case 56: case 57: return 'Freezing drizzle';
      case 61: case 63: case 65: return 'Rain';
      case 66: case 67: return 'Freezing rain';
      case 71: case 73: case 75: case 77: return 'Snow';
      case 80: case 81: case 82: return 'Rain showers';
      case 85: case 86: return 'Snow showers';
      case 95: return 'Thunderstorm';
      case 96: case 99: return 'Thunderstorm with hail';
      default: return 'Conditions unavailable';
    }
  }

  function isoTimeLabel(iso) {
    var p = parseIso(iso);
    return p ? hourMinuteLabel(p.hour, p.minute) : '';
  }

  /** Shrinks text to fit a width. */
  function fitText(value, x, y, size, maxWidth, color, align, weight) {
    var w = textWidth(value, size, weight);
    if (w > maxWidth && w > 0) size *= maxWidth / w;
    text(value, x, y, size, color, align, weight);
  }

  function forecastHeader(w, u, left, right, top) {
    fitText(settings.locationName, left, top + 15 * u, 15 * u, (right - left) * 0.55,
      c3(SECONDARY), 'left');

    var info = '';
    if (weatherState.savedAt) {
      var p = localParts(weatherState.savedAt);
      info = 'Updated ' + hourMinuteLabel(p.hour, p.minute);
      if (!weatherState.lastOk) info += ' (last update failed)';
      info += '  \u2022  ';
    }
    info += 'Tap to return';
    fitText(info, right, top + 14 * u, 10.5 * u, (right - left) * 0.42, c3(MUTED), 'right');
  }

  function todayBlock(w, u, left, top, detailsLeft, detailsRight, detailsTop) {
    var unit = settings.celsius ? '\u00b0C' : '\u00b0F';
    var windUnit = settings.celsius ? 'km/h' : 'mph';

    drawIcon(iconFor(w.currentCode, w.isDay), left, top, 84 * u);

    var tx = left + 84 * u + 12 * u;
    text(w.temperature + unit, tx, top + 52 * u, 46 * u, c3(PRIMARY), 'left');
    fitText(describe(w.currentCode), tx, top + 74 * u, 15 * u, 130 * u, c3(SECONDARY), 'left');

    var x0 = detailsLeft === null
      ? tx + Math.max(textWidth(w.temperature + unit, 46 * u), 110 * u) + 18 * u
      : detailsLeft;
    var colW = (detailsRight - x0) / 2;
    var rows = [
      ['Feels like', w.feelsLike + '\u00b0'],
      ['High / Low', w.high + '\u00b0 / ' + w.low + '\u00b0'],
      ['Rain chance', pct(w.precipitation)],
      ['Humidity', pct(w.humidity)],
      ['Wind', w.windSpeed + ' ' + windUnit + ' ' + compass(w.windDirection)],
      ['Sun', isoTimeLabel(w.sunrise) + ' \u2013 ' + isoTimeLabel(w.sunset)]
    ];
    var detailTop = detailsTop === undefined ? top + 22 * u : detailsTop;
    for (var i = 0; i < rows.length; i++) {
      var cx = x0 + (i < 3 ? 0 : colW);
      var cy = detailTop + (i % 3) * 20 * u + 13 * u;
      var label = rows[i][0] + '  ';
      text(label, cx, cy, 13 * u, c3(SECONDARY), 'left');
      fitText(rows[i][1], cx + textWidth(label, 13 * u), cy, 13 * u,
        colW - textWidth(label, 13 * u) - 6 * u, c3(PRIMARY), 'left');
    }
  }

  function sectionLabel(value, x, y, u) {
    text(value, x, y + 12 * u, 11 * u, c3(ACCENT), 'left');
  }

  function hourCell(h, first, cx, top, u) {
    var p = parseIso(h.time);
    text(first ? 'Now' : (p ? hourLabel(p.hour) : ''), cx, top + 11 * u, 11 * u,
      c3(SECONDARY), 'center');
    drawIcon(iconFor(h.code, h.isDay), cx - 14 * u, top + 15 * u, 28 * u);
    text(h.temperature + '\u00b0', cx, top + 59 * u, 15 * u, c3(PRIMARY), 'center');
    text(pct(h.precipitation), cx, top + 72 * u, 10 * u, c3(RAIN), 'center');
  }

  function drawForecastScreen() {
    var w = currentWeather();
    var portrait = H > W * 1.1;
    var u = portrait ? Math.min(W / 375, H / 667) : Math.min(W / 667, H / 375);
    var NW = portrait ? 375 : 667;
    var NH = portrait ? 667 : 375;
    // Center the nominal layout.
    var ox = (W - NW * u) / 2;
    var oy = (H - NH * u) / 2;
    var left = ox + 14 * u;
    var right = ox + (NW - 14) * u;
    var y = oy + 8 * u;
    var i;

    forecastHeader(w, u, left, right, y);
    y += 24 * u;

    if (!w || !w.hasDetails) {
      text('The forecast hasn\u2019t been downloaded yet.', W / 2, H / 2 - 8 * u, 16 * u,
        c3(SECONDARY), 'center');
      text('It will appear after the next weather update.', W / 2, H / 2 + 16 * u, 16 * u,
        c3(SECONDARY), 'center');
      return;
    }

    if (!portrait) {
      todayBlock(w, u, left, y, null, right);
      y += 92 * u;

      sectionLabel('Next 12 hours', left, y, u);
      y += 18 * u;
      var hw = (right - left) / 12;
      for (i = 0; i < w.hours.length; i++) {
        hourCell(w.hours[i], i === 0, left + hw * i + hw / 2, y, u);
      }
      y += 80 * u;

      sectionLabel('7 days', left, y, u);
      y += 18 * u;
      var dw = (right - left) / w.days.length;
      for (i = 0; i < w.days.length; i++) {
        var d = w.days[i];
        var p = parseIso(d.date);
        var l = left + dw * i + 3 * u;
        var cw = dw - 6 * u;
        var cx = l + cw / 2;
        ctx.fillStyle = c3(CARD);
        roundRect(l, y, cw, 112 * u, 8 * u);
        ctx.fill();
        text(i === 0 ? 'Today' : dayName(p), cx, y + 19 * u, 13 * u, c3(PRIMARY), 'center');
        text(p.month + '/' + p.day, cx, y + 32 * u, 10 * u, c3(MUTED), 'center');
        drawIcon(iconFor(d.code), cx - 19 * u, y + 36 * u, 38 * u);
        fitText(d.high + '\u00b0 / ' + d.low + '\u00b0', cx, y + 90 * u, 13 * u, cw - 6 * u,
          c3(PRIMARY), 'center');
        text('Rain ' + pct(d.precipitation), cx, y + 105 * u, 10 * u, c3(RAIN), 'center');
      }
    } else {
      // In portrait the details go under the icon and temperature.
      todayBlock(w, u, left, y, left, right, y + 90 * u);
      y += 156 * u;

      sectionLabel('Next 12 hours', left, y, u);
      y += 18 * u;
      var hw2 = (right - left) / 6;
      for (i = 0; i < w.hours.length; i++) {
        var rowY = y + (i < 6 ? 0 : 82 * u);
        hourCell(w.hours[i], i === 0, left + hw2 * (i % 6) + hw2 / 2, rowY, u);
      }
      y += 170 * u;

      sectionLabel('7 days', left, y, u);
      y += 18 * u;
      for (i = 0; i < w.days.length; i++) {
        var dd = w.days[i];
        var pp = parseIso(dd.date);
        var ry = y + i * 34 * u;
        ctx.fillStyle = c3(CARD);
        roundRect(left, ry, right - left, 30 * u, 7 * u);
        ctx.fill();
        text(i === 0 ? 'Today' : dayName(pp), left + 10 * u, ry + 20 * u, 14 * u,
          c3(PRIMARY), 'left');
        text(pp.month + '/' + pp.day, left + 62 * u, ry + 20 * u, 11 * u, c3(MUTED), 'left');
        drawIcon(iconFor(dd.code), left + 110 * u, ry + 1 * u, 28 * u);
        text(dd.high + '\u00b0 / ' + dd.low + '\u00b0', left + 160 * u, ry + 20 * u, 14 * u,
          c3(PRIMARY), 'left');
        text('Rain ' + pct(dd.precipitation), right - 10 * u, ry + 20 * u, 12 * u,
          c3(RAIN), 'right');
      }
    }
  }

  // ---------------------------------------------------------------- draw

  function draw() {
    if (!W || !H) return;
    night = isNightNow();
    document.body.className = night ? 'night' : '';

    ctx.fillStyle = col(10, 12, 15);
    ctx.fillRect(0, 0, W, H);
    document.getElementById('stage').style.background = night ? '#000' : '#0a0c0f';

    if (screen === 'forecast') {
      drawForecastScreen();
    } else {
      drawClockScreen();
    }
  }

  // ---------------------------------------------------------------- ticks

  var tickTimer = null;
  var forecastTimer = null;
  var previewTimer = null;
  var FORECAST_TIMEOUT = 60 * 1000;

  function tick() {
    clearTimeout(tickTimer);
    draw();
    maybeFetchWeather();
    var now = Date.now();
    tickTimer = setTimeout(tick, 60000 - (now % 60000) + 50);
  }

  function schedulePreviewEnd() {
    clearTimeout(previewTimer);
    var left = settings.previewNightUntil - Date.now();
    if (left > 0) previewTimer = setTimeout(draw, left + 50);
  }

  function showForecast() {
    screen = 'forecast';
    draw();
    restartForecastTimer();
  }

  function restartForecastTimer() {
    clearTimeout(forecastTimer);
    forecastTimer = setTimeout(showClock, FORECAST_TIMEOUT);
  }

  function showClock() {
    clearTimeout(forecastTimer);
    screen = 'clock';
    lastTap = { time: 0, x: 0, y: 0 };
    draw();
  }

  // ---------------------------------------------------------------- touch

  var LONG_PRESS = 600;
  var press = null;
  var lastTap = { time: 0, x: 0, y: 0 };
  var DOUBLE_TAP_TIME = 450;
  var DOUBLE_TAP_DIST = 50;
  var lastDoubleTapTime = 0;

  function toggleClockExpanded() {
    lastDoubleTapTime = Date.now();
    lastTap = { time: 0, x: 0, y: 0 };
    clockExpanded = !clockExpanded;
    settings.clockExpanded = clockExpanded;
    saveSettings();
    draw();
  }

  function pointFrom(e) {
    var t = e.changedTouches ? e.changedTouches[0] : e;
    var rect = canvas.getBoundingClientRect();
    return { x: t.clientX - rect.left, y: t.clientY - rect.top };
  }

  function inBox(p, b) {
    return b && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
  }

  function pressStart(e) {
    if (e.cancelable) e.preventDefault();
    var p = pointFrom(e);
    if (screen === 'forecast') restartForecastTimer();
    clearTimeout(press && press.timer);
    press = {
      x: p.x, y: p.y, fired: false,
      timer: setTimeout(function () {
        press.fired = true;
        if (screen !== 'clock') return;
        if (inBox(p, iconBox)) showForecast();
        else openSettings();
      }, LONG_PRESS)
    };
  }

  function pressMove(e) {
    if (!press) return;
    var p = pointFrom(e);
    if (Math.abs(p.x - press.x) > 12 || Math.abs(p.y - press.y) > 12) {
      clearTimeout(press.timer);
      press = null;
      lastTap = { time: 0, x: 0, y: 0 };
    }
  }

  function pressEnd(e) {
    if (e.cancelable) e.preventDefault();
    if (!press) return;
    clearTimeout(press.timer);
    var wasLong = press.fired;
    var p = pointFrom(e);
    press = null;

    if (wasLong) {
      lastTap = { time: 0, x: 0, y: 0 };
      return;
    }

    // A tap on the forecast returns to the clock.
    if (screen === 'forecast') {
      showClock();
      return;
    }

    if (screen === 'clock') {
      var now = Date.now();
      var dt = now - lastTap.time;
      var dx = p.x - lastTap.x;
      var dy = p.y - lastTap.y;
      if (dt > 40 && dt < DOUBLE_TAP_TIME && (dx * dx + dy * dy) < DOUBLE_TAP_DIST * DOUBLE_TAP_DIST) {
        if (clockExpanded || inBox(p, clockBox)) {
          toggleClockExpanded();
        } else {
          lastTap = { time: 0, x: 0, y: 0 };
        }
      } else if (clockExpanded || inBox(p, clockBox)) {
        lastTap = { time: now, x: p.x, y: p.y };
      } else {
        lastTap = { time: 0, x: 0, y: 0 };
      }
    }
  }

  canvas.addEventListener('touchstart', pressStart, { passive: false });
  canvas.addEventListener('touchmove', pressMove, { passive: false });
  canvas.addEventListener('touchend', pressEnd, { passive: false });
  canvas.addEventListener('touchcancel', function () {
    if (press) clearTimeout(press.timer);
    press = null;
    lastTap = { time: 0, x: 0, y: 0 };
  });
  canvas.addEventListener('mousedown', function (e) {
    if (!('ontouchstart' in window)) pressStart(e);
  });
  canvas.addEventListener('mousemove', function (e) {
    if (!('ontouchstart' in window)) pressMove(e);
  });
  canvas.addEventListener('mouseup', function (e) {
    if (!('ontouchstart' in window)) pressEnd(e);
  });
  canvas.addEventListener('dblclick', function (e) {
    if (Date.now() - lastDoubleTapTime < 500) return;
    var p = pointFrom(e);
    if (screen === 'clock' && (clockExpanded || inBox(p, clockBox))) {
      toggleClockExpanded();
    }
  });
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // Stop iOS from scrolling or bouncing the clock page.
  document.addEventListener('touchmove', function (e) {
    if (!settingsOpen && e.cancelable) e.preventDefault();
  }, { passive: false });

  // ------------------------------------------------------------- settings

  var settingsOpen = false;
  var $ = function (id) { return document.getElementById(id); };

  function openSettings() {
    lastTap = { time: 0, x: 0, y: 0 };
    settingsOpen = true;
    $('stage').className = 'hidden';
    $('settings').className = '';
    $('settings').scrollTop = 0;
    fillSettings();
    updateStatus();
  }

  function closeSettings() {
    lastTap = { time: 0, x: 0, y: 0 };
    settingsOpen = false;
    saveSettings();
    $('settings').className = 'hidden';
    $('stage').className = '';
    screen = 'clock';
    resize();
    tick();
  }

  function formatStamp(timestamp) {
    if (!timestamp) return 'never';
    var p = localParts(timestamp);
    return p.month + '/' + p.day + ' ' + hourMinuteLabel(p.hour, p.minute);
  }

  function updateStatus() {
    var w = currentWeather();
    var unit = settings.celsius ? '\u00b0C' : '\u00b0F';
    var lines = [];
    lines.push('Location: ' + settings.locationName);
    if (w) {
      lines.push('Now: ' + w.temperature + unit + ', ' + describe(w.currentCode)
        + '. Today: high ' + w.high + '\u00b0, low ' + w.low + '\u00b0, rain '
        + pct(w.precipitation) + '.');
    } else {
      lines.push('Weather: not downloaded yet.');
    }
    lines.push('Last successful update: ' + formatStamp(w ? weatherState.savedAt : 0));
    lines.push('Last attempt: ' + formatStamp(weatherState.lastAttemptAt)
      + (weatherState.lastAttemptAt ? (weatherState.lastOk ? ' (worked)' : ' (failed)') : ''));
    if (!weatherState.lastOk && weatherState.lastError) {
      lines.push('Last error: ' + weatherState.lastError);
    }

    var box = $('status');
    box.innerHTML = '';
    for (var i = 0; i < lines.length; i++) {
      var div = document.createElement('div');
      div.textContent = lines[i];
      box.appendChild(div);
    }

    $('location-label').textContent = settings.locationName;
    $('wake-status').textContent = wakeStatus;
    document.body.className = isNightNow() ? 'night' : '';
  }

  function fillHourSelect(select, value) {
    select.innerHTML = '';
    for (var h = 0; h < 24; h++) {
      var option = document.createElement('option');
      option.value = String(h);
      option.textContent = hourLabel(h);
      select.appendChild(option);
    }
    select.value = String(value);
  }

  function fillSettings() {
    var radios = document.getElementsByName('nightColor');
    for (var i = 0; i < radios.length; i++) {
      radios[i].checked = Number(radios[i].value) === settings.nightColor;
    }
    fillHourSelect($('night-start'), settings.nightStart);
    fillHourSelect($('night-end'), settings.nightEnd);
    $('use24').checked = !!settings.use24Hour;
    $('celsius').checked = !!settings.celsius;
    $('clock-expanded').checked = !!clockExpanded;
    $('refresh').value = String(settings.refreshMinutes);
    for (var j = 0; j < sliders.length; j++) sliders[j].sync();
  }

  /** Builds a big slider with - and + buttons (hold to repeat). */
  var sliders = [];

  function buildSlider(el) {
    var key = el.getAttribute('data-key');
    var min = Number(el.getAttribute('data-min'));
    var max = Number(el.getAttribute('data-max'));
    var name = el.getAttribute('data-name');

    var label = document.createElement('div');
    label.className = 'name';
    var track = document.createElement('div');
    track.className = 'track';
    var minus = document.createElement('button');
    minus.type = 'button';
    minus.textContent = '\u2212';
    minus.setAttribute('aria-label', name + ' down');
    var plus = document.createElement('button');
    plus.type = 'button';
    plus.textContent = '+';
    plus.setAttribute('aria-label', name + ' up');
    var range = document.createElement('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = '1';
    range.setAttribute('aria-label', name);

    track.appendChild(minus);
    track.appendChild(range);
    track.appendChild(plus);
    el.appendChild(label);
    el.appendChild(track);

    function set(value) {
      value = Math.max(min, Math.min(max, Math.round(value)));
      settings[key] = value;
      range.value = String(value);
      label.textContent = name + ': ' + value + '%';
      saveSettings();
    }

    function sync() {
      range.value = String(settings[key]);
      label.textContent = name + ': ' + settings[key] + '%';
    }

    range.addEventListener('input', function () { set(Number(range.value)); });
    range.addEventListener('change', function () { set(Number(range.value)); });

    function holdButton(button, step) {
      var delay = null;
      var repeat = null;
      function stop() {
        clearTimeout(delay);
        clearInterval(repeat);
        delay = repeat = null;
      }
      function start(e) {
        if (e.cancelable) e.preventDefault();
        stop();
        set(settings[key] + step);
        delay = setTimeout(function () {
          repeat = setInterval(function () { set(settings[key] + step); }, 90);
        }, 450);
      }
      button.addEventListener('touchstart', start, { passive: false });
      button.addEventListener('touchend', stop);
      button.addEventListener('touchcancel', stop);
      button.addEventListener('mousedown', function (e) {
        if (!('ontouchstart' in window)) start(e);
      });
      button.addEventListener('mouseup', stop);
      button.addEventListener('mouseleave', stop);
    }

    holdButton(minus, -1);
    holdButton(plus, 1);
    sliders.push({ sync: sync });
  }

  var sliderEls = document.querySelectorAll('.slider');
  for (var si = 0; si < sliderEls.length; si++) buildSlider(sliderEls[si]);

  var colorRadios = document.getElementsByName('nightColor');
  for (var ri = 0; ri < colorRadios.length; ri++) {
    colorRadios[ri].addEventListener('change', function () {
      if (this.checked) {
        settings.nightColor = Number(this.value);
        saveSettings();
      }
    });
  }

  $('night-start').addEventListener('change', function () {
    settings.nightStart = Number(this.value);
    saveSettings();
    updateStatus();
  });
  $('night-end').addEventListener('change', function () {
    settings.nightEnd = Number(this.value);
    saveSettings();
    updateStatus();
  });
  $('use24').addEventListener('change', function () {
    settings.use24Hour = this.checked;
    saveSettings();
    fillHourSelect($('night-start'), settings.nightStart);
    fillHourSelect($('night-end'), settings.nightEnd);
  });
  $('celsius').addEventListener('change', function () {
    settings.celsius = this.checked;
    saveSettings();
    fetchWeather();
    updateStatus();
  });
  $('clock-expanded').addEventListener('change', function () {
    clockExpanded = this.checked;
    settings.clockExpanded = clockExpanded;
    saveSettings();
  });
  $('refresh').addEventListener('change', function () {
    settings.refreshMinutes = Number(this.value);
    saveSettings();
  });
  $('refresh-now').addEventListener('click', function () {
    fetchWeather();
    var b = this;
    b.textContent = 'Refreshing\u2026';
    setTimeout(function () { b.textContent = 'Refresh weather now'; updateStatus(); }, 2500);
  });
  $('preview-night').addEventListener('click', function () {
    settings.previewNightUntil = Date.now() + 20000;
    saveSettings();
    schedulePreviewEnd();
    closeSettings();
  });
  $('done-top').addEventListener('click', closeSettings);
  $('done-bottom').addEventListener('click', closeSettings);

  // Location search (Open-Meteo geocoding). A 5-digit entry is a US ZIP.
  var searching = false;

  $('search-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var query = $('search-box').value.replace(/^\s+|\s+$/g, '');
    if (!query || searching) return;
    $('search-box').blur();

    var url = 'https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&name='
      + encodeURIComponent(query);
    if (/^\d{5}$/.test(query)) url += '&countryCode=US';

    searching = true;
    $('search-status').textContent = 'Searching\u2026';
    $('results').innerHTML = '';

    getJson(url, function (error, body) {
      searching = false;
      var results = null;
      if (!error) {
        try { results = JSON.parse(body).results || []; } catch (e2) { error = 'Bad response'; }
      }
      if (error) {
        $('search-status').textContent = 'Search failed: ' + error;
        return;
      }
      if (!results.length) {
        $('search-status').textContent = 'No places found. Try a city name or a 5-digit ZIP code.';
        return;
      }
      $('search-status').textContent = 'Tap the right place:';
      for (var i = 0; i < results.length; i++) addResult(results[i]);
    });
  });

  function addResult(r) {
    var parts = [r.name];
    if (r.admin1 && r.admin1 !== r.name) parts.push(r.admin1);
    if (r.country_code && r.country_code !== 'US') parts.push(r.country || r.country_code);
    var name = parts.join(', ');
    var detail = r.postcodes && r.postcodes.length ? '  (' + r.postcodes[0] + ')' : '';

    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = name + detail;
    button.addEventListener('click', function () {
      settings.locationName = name;
      settings.latitude = r.latitude;
      settings.longitude = r.longitude;
      saveSettings();
      $('results').innerHTML = '';
      $('search-box').value = '';
      $('search-status').textContent = 'Location set to ' + name + '. Downloading weather\u2026';
      fetchWeather();
      updateStatus();
    });
    $('results').appendChild(button);
  }

  // ------------------------------------------------------------ wake lock

  // iOS 16.4+ can keep the screen on from a web page. Older iOS can't, so
  // Auto-Lock must be set to Never.
  var wakeStatus = 'This iPhone can\u2019t keep the screen on by itself from a web page, so set Auto-Lock to Never (step 2).';
  var wakeLock = null;

  function requestWakeLock() {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      navigator.wakeLock.request('screen').then(function (lock) {
        wakeLock = lock;
        wakeStatus = 'Screen keep-awake is on while the clock is open. Auto-Lock Never is still a good backup.';
      }, function () {
        wakeStatus = 'Keep-awake was blocked; set Auto-Lock to Never (step 2).';
      });
    } catch (e) {
      // Not supported.
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
      if (!settingsOpen) tick();
    }
  });

  // ---------------------------------------------------------------- start

  window.addEventListener('resize', function () { setTimeout(resize, 50); });
  window.addEventListener('orientationchange', function () { setTimeout(resize, 300); });
  window.addEventListener('pageshow', function () { resize(); tick(); });

  resize();
  tick();
  schedulePreviewEnd();
  requestWakeLock();

  // Redraw once the digit font has loaded.
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { draw(); });
  }
  setTimeout(draw, 400);
  setTimeout(draw, 1500);

  // Works offline after the first visit (where supported).
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    try {
      navigator.serviceWorker.register('sw.js').then(null, function () {});
    } catch (e) {
      // Ignore.
    }
  }
})();
