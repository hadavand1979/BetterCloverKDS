const { AppState, Platform } = require('react-native');

const TICKET_CHANNEL = 'new-tickets';
const CHIME_SOUND = 'chime.wav';

let audioContext = null;
let htmlAudio = null;
let nativePlayer = null;
let nativeLoading = null;
let alertsReady = null;
let listening = false;
let chimeAsset = null;

try {
  chimeAsset = require('../assets/chime.wav');
} catch (error) {
  chimeAsset = null;
}

function electronBridge() {
  if (typeof window === 'undefined') return null;
  const bridge = window.betterCloverKds;
  if (!bridge || bridge.shell !== 'electron') return null;
  return bridge;
}

function assetUrl(asset) {
  if (!asset) return '';
  if (typeof asset === 'string') return asset;
  if (typeof asset.uri === 'string') return asset.uri;
  if (typeof asset.default === 'string') return asset.default;
  return '';
}

function webContext() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioContext) audioContext = new Ctx();
  return audioContext;
}

function tone(ctx, when, frequency, duration) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(frequency, when);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(0.22, when + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(when);
  osc.stop(when + duration + 0.02);
}

function playWebTone() {
  const ctx = webContext();
  if (!ctx) return;
  const start = () => {
    const now = ctx.currentTime;
    tone(ctx, now, 523.25, 0.12);
    tone(ctx, now + 0.13, 659.25, 0.22);
  };
  if (ctx.state === 'running') {
    start();
    return;
  }
  const pending = ctx.resume();
  if (pending && typeof pending.then === 'function') pending.then(start).catch(() => {});
  else start();
}

function htmlChime() {
  if (typeof Audio === 'undefined') return null;
  const url = assetUrl(chimeAsset);
  if (!url) return null;
  if (!htmlAudio) {
    htmlAudio = new Audio(url);
    htmlAudio.preload = 'auto';
  }
  return htmlAudio;
}

function playHtmlChime() {
  const audio = htmlChime();
  if (!audio) return false;
  try {
    audio.currentTime = 0;
  } catch (error) {
    // The file can still play from the start when it has not finished loading.
  }
  const pending = audio.play();
  if (pending && typeof pending.catch === 'function') {
    pending.catch(() => playWebTone());
  }
  return true;
}

function pageIsBackground() {
  if (typeof document === 'undefined') return false;
  if (document.hidden) return true;
  return typeof document.hasFocus === 'function' && !document.hasFocus();
}

function notifyWeb(titles) {
  if (typeof Notification === 'undefined' || !pageIsBackground()) return;
  const list = titles || [];
  const show = () => {
    const note = new Notification(list.length > 1 ? `${list.length} new tickets` : 'New ticket', {
      body: list.slice(0, 4).join('\n') || 'A new ticket is on the board.',
    });
    note.onclick = () => {
      window.focus();
      note.close();
    };
  };
  if (Notification.permission === 'granted') show();
}

function listenForUnlock() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  const unlock = () => {
    const ctx = webContext();
    if (ctx && ctx.state !== 'running') {
      const pending = ctx.resume();
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    }
    const audio = htmlChime();
    if (audio && audio.paused) audio.load();
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock);
  document.addEventListener('visibilitychange', unlock);
}

function appIsActive() {
  return AppState.currentState === 'active';
}

function notifications() {
  if (Platform.OS === 'web') return null;
  try {
    return require('expo-notifications');
  } catch (error) {
    return null;
  }
}

function installNotificationHandler() {
  const Notifications = notifications();
  if (!Notifications || typeof Notifications.setNotificationHandler !== 'function') return;
  Notifications.setNotificationHandler({
    handleNotification: async () => {
      const inFront = appIsActive();
      return {
        shouldPlaySound: true,
        shouldSetBadge: false,
        shouldShowBanner: !inFront,
        shouldShowList: !inFront,
      };
    },
  });
}

function ensureNativeAlerts() {
  if (Platform.OS === 'web') return Promise.resolve(false);
  if (alertsReady) return alertsReady;
  alertsReady = (async () => {
    const Notifications = notifications();
    if (!Notifications) return false;
    if (Platform.OS === 'android') {
      const channel = {
        name: 'New tickets',
        importance: Notifications.AndroidImportance.MAX,
        sound: CHIME_SOUND,
        vibrationPattern: [0, 180, 80, 180],
        enableVibrate: true,
      };
      try {
        await Notifications.setNotificationChannelAsync(TICKET_CHANNEL, {
          ...channel,
          audioAttributes: {
            usage: Notifications.AndroidAudioUsage.ALARM,
            contentType: Notifications.AndroidAudioContentType.SONIFICATION,
            flags: { enforceAudibility: true, requestHardwareAudioVideoSynchronization: false },
          },
        });
      } catch (error) {
        await Notifications.setNotificationChannelAsync(TICKET_CHANNEL, channel);
      }
    }
    const current = await Notifications.getPermissionsAsync();
    const iosStatus = current.ios && current.ios.status;
    const undecided = current.status === 'undetermined' || iosStatus === 0 || iosStatus === 'notDetermined';
    if (current.status !== 'granted' && undecided) {
      await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: false, allowSound: true },
      });
    }
    return true;
  })().catch(() => {
    alertsReady = null;
    return false;
  });
  return alertsReady;
}

async function presentNativeAlert(titles) {
  const ready = await ensureNativeAlerts();
  const Notifications = notifications();
  if (!ready || !Notifications) return;
  const list = titles.length ? titles : ['New ticket'];
  await Notifications.scheduleNotificationAsync({
    content: {
      title: list.length > 1 ? `${list.length} new tickets` : 'New ticket',
      body: list.slice(0, 4).join('\n'),
      sound: CHIME_SOUND,
    },
    trigger: Platform.OS === 'android' ? { channelId: TICKET_CHANNEL } : null,
  });
}

function loadNativePlayer() {
  if (nativePlayer) return Promise.resolve(nativePlayer);
  if (!nativeLoading) {
    nativeLoading = (async () => {
      const { createAudioPlayer, preload, setAudioModeAsync } = require('expo-audio');
      const source = chimeAsset || require('../assets/chime.wav');
      const mode = {
        playsInSilentMode: true,
        interruptionMode: 'duckOthers',
        shouldPlayInBackground: true,
      };
      try {
        await setAudioModeAsync(mode);
      } catch (error) {
        await setAudioModeAsync({
          playsInSilentMode: true,
          interruptionMode: 'duckOthers',
        });
      }
      if (typeof preload === 'function') {
        try {
          await preload(source);
        } catch (error) {
          // Playback can load the file itself when preload is unavailable.
        }
      }
      nativePlayer = createAudioPlayer(source);
      nativePlayer.volume = 1;
      return nativePlayer;
    })();
  }
  return nativeLoading;
}

async function playNativeChime() {
  try {
    const player = await loadNativePlayer();
    const start = Date.now();
    while (player && !player.isLoaded && Date.now() - start < 1500) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    if (!player) {
      await presentNativeAlert([]);
      return;
    }
    player.volume = 1;
    if (player.playing) player.pause();
    try {
      await player.seekTo(0);
    } catch (error) {
      // Playback can start at the beginning when the file is still opening.
    }
    player.play();
  } catch (error) {
    await presentNativeAlert([]);
  }
}

function prepareChime() {
  if (Platform.OS === 'web') {
    listenForUnlock();
    webContext();
    htmlChime();
    return;
  }
  loadNativePlayer().catch(() => {});
}

function armChime() {
  if (Platform.OS !== 'web') {
    loadNativePlayer().catch(() => {});
    return;
  }
  prepareChime();
  if (electronBridge()) return;
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
    const pending = Notification.requestPermission();
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  }
}

function playChime() {
  const bridge = electronBridge();
  if (bridge && typeof bridge.playChime === 'function') {
    Promise.resolve(bridge.playChime()).catch(() => playHtmlChime() || playWebTone());
    return;
  }
  if (Platform.OS === 'web') {
    if (!playHtmlChime()) playWebTone();
    return;
  }
  if (!appIsActive()) return;
  playNativeChime().catch(() => {});
}

function notifyNewTickets(titles) {
  const list = (titles || []).map((title) => String(title || '').trim()).filter(Boolean);
  const bridge = electronBridge();
  if (bridge && typeof bridge.notifyTickets === 'function') {
    Promise.resolve(bridge.notifyTickets(list)).catch(() => notifyWeb(list));
    return;
  }
  if (Platform.OS === 'web') {
    notifyWeb(list);
    return;
  }
  if (appIsActive()) return;
  presentNativeAlert(list).catch(() => {});
}

installNotificationHandler();

function requestChimePermission() {
  if (Platform.OS === 'web') return Promise.resolve(false);
  alertsReady = null;
  return ensureNativeAlerts();
}

module.exports = { playChime, prepareChime, armChime, notifyNewTickets, requestChimePermission };
