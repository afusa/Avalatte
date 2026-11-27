// Lightweight i18n for the local dashboard. Plain script (not a module,
// since app.js is loaded as one too) exposing t()/setLang()/getLang() on
// window. Language is auto-detected from the browser on first load, then
// remembered in localStorage once the user picks one explicitly.

(function () {
  const STORAGE_KEY = 'avalatte:lang';
  const SUPPORTED = ['en', 'fr'];

  const dict = {
    en: {
      lang_name: 'English',
      tab_settings: 'Settings',
      tab_map: 'Map',

      welcome_step: 'Step 1 of 3',
      welcome_title: 'What should guildmates call you?',
      welcome_text: 'This is the name that shows on the shared map when you enter a zone. Your in-game name is the safe pick.',
      welcome_name_placeholder: 'Your name',
      continue: 'Continue',
      welcome_hint: 'You can change it later from the dashboard',
      welcome_err_empty: 'Enter a name first.',

      setup_step: 'Step 2 of 3 · one calibration',
      setup_title: 'Show Avalatte where your zone name sits',
      setup_text: 'Switch to Albion and hold still on the normal gameplay screen — no need to open the map. Avalatte grabs one frame so it can learn where the current-zone name appears. Once per resolution — never again after that.',
      setup_step1: 'Alt-tab into Albion Online',
      setup_step2: "Wait for the shutter — you'll land back here",
      start_capture: 'Start capture',
      skip_for_now: 'Skip for now',

      countdown_title: 'Switch to the game and hold still',
      countdown_text: 'Nothing is uploaded during calibration. The frame stays on this machine until you save the crop.',
      cancel: 'Cancel',

      crop_title: 'Line the box up with the zone-name widget',
      crop_text: 'Where it reads the current zone name on the normal gameplay screen. It automatically figures out where the name starts and ends within the box, so no need to crop tightly around just the text.',
      crop_example_caption: 'This is the current-map-name box in Albion — the small bar near the top of the screen showing the zone\'s tier, name, and a clock while the world map is open (yours may also show a player count or range before the tier, depending on the zone). Find that same bar on your own screenshot below and drag a box around it, covering it fully edge to edge.',
      capturing: 'Capturing…',
      window_not_found_warning: 'Couldn’t find the Albion Online window — this is a raw screenshot of a monitor instead, which may not even show the game. Make sure Albion Online is open and not minimized, then click "Capture again".',
      crop_drag_hint: 'Drag the box onto the widget, and drag the gold handle on its edge to resize — horizontally, vertically, or both at once. Scroll to zoom in for a closer look.',
      save_crop: 'Save crop',
      capture_again: 'Capture again',
      done: 'Done',
      test_read: 'Test read: {zone}',
      test_read_no_match: 'Read {lines} but no zone matched — try a tighter box.',
      test_read_no_text: 'No text found in that box — try a tighter box.',

      room_step: 'Step 3 of 3 · optional',
      room_onboard_title: "Join your guild's room",
      room_onboard_text: "A room is a shared map: everyone who enters the same room name and password sees each other's captures live, as they happen. Ask whoever hosts your guild's room for both — or pick a new name and password now to start one (whoever pushes or views a room first is the one who sets its password).",
      room_onboard_hint: 'You can join or change this anytime later from the dashboard',
      room_err_empty: 'Enter a room name first, or skip for now.',

      about_text: "Captures locally on this machine and pushes sightings to your guild's server. The map itself lives on the server — this page can show it, but it's not stored here.",
      share_discord_title: 'Copy an invite link to paste in Discord',
      share_discord: 'Share to Discord',
      share_discord_copied: 'Copied! Paste in Discord',
      share_discord_failed: 'Could not copy',
      open_shared_map: 'Open shared map ↗',

      update_available: 'Version {version} is available.',
      update_download: 'Download update',
      update_now: 'Update now',
      update_downloading: 'Downloading…',
      update_restart: 'Restart to update',
      update_restarting: 'Restarting…',
      update_retry: 'Update failed — retry',
      dismiss: 'Dismiss',

      agent_running: 'Agent running',
      agent_paused: 'Agent paused',
      status_sub_running: 'Capture via hotkey or the button below · nothing scans on its own',
      status_sub_paused: 'Hotkey capture is off — press Resume to arm it again',
      current_zone: 'current zone · {ago}',
      no_zone_yet: 'no zone read yet',
      pause: 'Pause',
      resume: 'Resume',

      stat_player: 'Player',
      stat_frames: 'Frames scanned',
      stat_last_reading: 'Last reading',
      stat_none_yet: '(none yet)',
      stat_server: 'Server',
      reachable: 'reachable',
      unreachable: 'unreachable',
      edit_name_title: 'Edit display name',

      room_label: 'Room',
      room_saved_locally: 'saved locally',
      upload_to_room: 'Upload to room',
      room_placeholder: 'Room',
      room_password: 'Room password',
      room_password_placeholder: 'Room password',
      save: 'Save',
      server_line: 'Server {url} {reachable} · pushing to room "{room}"',
      profile_saved: 'Saved — room "{room}".',

      manual_capture: 'Manual capture',
      manual_capture_text: 'Press the hotkey in-game, or use this button — same effect either way.',
      capture_now: 'Capture now',
      mute_sounds_title: 'Mute capture sounds',
      unmute_sounds_title: 'Unmute capture sounds',

      zone_crop: 'Zone-title crop',
      zone_crop_text: 'Redo this only if readings stop after a resolution or UI-scale change.',
      recalibrate: 'Recalibrate…',
      crop_summary: 'crop x{x} y{y} · {w}×{h}',

      recent_captures: 'Recent captures',
      last_5: 'last 5',
      upload_sent: 'sent',
      upload_skipped: 'skipped',
      upload_failed: 'failed',

      notes: 'Notes',

      display_name_title: 'Display name',
      display_name_text: 'Shown on the shared map when you enter a zone.',
      player_name_placeholder: 'Player name',
      edit_name_err_empty: 'Name cannot be empty.',

      failed_status: 'Failed ({status})',
      agent_unreachable: 'Could not reach the local agent.',

      just_now: 'just now',
      secs_ago: '{n}s ago',
      mins_ago: '{n}m ago',
      hours_ago: '{n}h ago',

      discord_invite: 'Join the Avalatte map for room "{room}": {link}',
    },
    fr: {
      lang_name: 'Français',
      tab_settings: 'Paramètres',
      tab_map: 'Carte',

      welcome_step: 'Étape 1 sur 3',
      welcome_title: 'Comment veux-tu que ta guilde t’appelle ?',
      welcome_text: 'C’est le nom affiché sur la carte partagée quand tu entres dans une zone. Ton nom en jeu est le choix le plus sûr.',
      welcome_name_placeholder: 'Ton nom',
      continue: 'Continuer',
      welcome_hint: 'Tu pourras le changer plus tard depuis le tableau de bord',
      welcome_err_empty: 'Entre un nom d’abord.',

      setup_step: 'Étape 2 sur 3 · un calibrage',
      setup_title: 'Indique à Avalatte où se trouve le nom de ta zone',
      setup_text: "Passe sur Albion et reste immobile sur l’écran de jeu normal — pas besoin d’ouvrir la carte. Avalatte capture une image pour apprendre où le nom de la zone actuelle apparaît. Une seule fois par résolution — plus jamais après ça.",
      setup_step1: 'Alt-tab vers Albion Online',
      setup_step2: 'Attends le déclic — tu reviendras ici automatiquement',
      start_capture: 'Démarrer la capture',
      skip_for_now: 'Passer pour l’instant',

      countdown_title: 'Passe sur le jeu et reste immobile',
      countdown_text: 'Rien n’est envoyé pendant le calibrage. L’image reste sur cette machine jusqu’à ce que tu enregistres le cadrage.',
      cancel: 'Annuler',

      crop_title: 'Aligne le cadre sur le widget du nom de zone',
      crop_text: 'Là où le nom de la zone actuelle est lu sur l’écran de jeu normal. Le début et la fin du nom sont détectés automatiquement dans le cadre, pas besoin de le recadrer précisément autour du texte.',
      crop_example_caption: 'Voici la boîte du nom de la carte actuelle dans Albion — la petite barre en haut de l\'écran qui affiche le palier de la zone, son nom et une horloge quand la carte du monde est ouverte (la tienne peut aussi afficher un nombre ou une fourchette de joueurs avant le palier, selon la zone). Repère cette même barre sur ta propre capture ci-dessous et encadre-la entièrement, bord à bord.',
      capturing: 'Capture en cours…',
      window_not_found_warning: 'Impossible de trouver la fenêtre d’Albion Online — ceci est une simple capture d’écran d’un moniteur, qui ne montre peut-être même pas le jeu. Vérifie qu’Albion Online est ouvert et non réduit, puis clique sur « Recapturer ».',
      crop_drag_hint: 'Fais glisser le cadre sur le widget, et fais glisser la poignée dorée sur son bord pour le redimensionner — horizontalement, verticalement, ou les deux à la fois. Utilise la molette pour zoomer.',
      save_crop: 'Enregistrer le cadrage',
      capture_again: 'Recapturer',
      done: 'Terminé',
      test_read: 'Lecture test : {zone}',
      test_read_no_match: 'Lu {lines} mais aucune zone ne correspond — essaie un cadre plus précis.',
      test_read_no_text: 'Aucun texte trouvé dans ce cadre — essaie un cadre plus précis.',

      room_step: 'Étape 3 sur 3 · optionnel',
      room_onboard_title: 'Rejoins le salon de ta guilde',
      room_onboard_text: 'Un salon est une carte partagée : tout le monde qui entre le même nom et mot de passe de salon voit les captures des autres en direct, au fur et à mesure. Demande à qui héberge le salon de ta guilde les deux — ou choisis un nouveau nom et mot de passe maintenant pour en créer un (le premier à envoyer ou consulter un salon est celui qui définit son mot de passe).',
      room_onboard_hint: 'Tu pourras rejoindre ou changer ça à tout moment depuis le tableau de bord',
      room_err_empty: 'Entre un nom de salon d’abord, ou passe pour l’instant.',

      about_text: "Capture localement sur cette machine et envoie les relevés au serveur de ta guilde. La carte elle-même vit sur le serveur — cette page peut l’afficher, mais elle n’est pas stockée ici.",
      share_discord_title: 'Copier un lien d’invitation à coller sur Discord',
      share_discord: 'Partager sur Discord',
      share_discord_copied: 'Copié ! Colle-le sur Discord',
      share_discord_failed: 'Impossible de copier',
      open_shared_map: 'Ouvrir la carte partagée ↗',

      update_available: 'La version {version} est disponible.',
      update_download: 'Télécharger la mise à jour',
      update_now: 'Mettre à jour',
      update_downloading: 'Téléchargement…',
      update_restart: 'Redémarrer pour mettre à jour',
      update_restarting: 'Redémarrage…',
      update_retry: 'Échec — réessayer',
      dismiss: 'Ignorer',

      agent_running: 'Agent actif',
      agent_paused: 'Agent en pause',
      status_sub_running: 'Capture via le raccourci ou le bouton ci-dessous · rien ne scanne tout seul',
      status_sub_paused: 'La capture par raccourci est désactivée — appuie sur Reprendre pour la réarmer',
      current_zone: 'zone actuelle · {ago}',
      no_zone_yet: 'aucune zone lue pour l’instant',
      pause: 'Pause',
      resume: 'Reprendre',

      stat_player: 'Joueur',
      stat_frames: 'Images scannées',
      stat_last_reading: 'Dernière lecture',
      stat_none_yet: '(aucune pour l’instant)',
      stat_server: 'Serveur',
      reachable: 'joignable',
      unreachable: 'injoignable',
      edit_name_title: 'Modifier le nom affiché',

      room_label: 'Salon',
      room_saved_locally: 'enregistré localement',
      upload_to_room: 'Envoyer vers le salon',
      room_placeholder: 'Salon',
      room_password: 'Mot de passe du salon',
      room_password_placeholder: 'Mot de passe du salon',
      save: 'Enregistrer',
      server_line: 'Serveur {url} {reachable} · envoi vers le salon « {room} »',
      profile_saved: 'Enregistré — salon « {room} ».',

      manual_capture: 'Capture manuelle',
      manual_capture_text: 'Appuie sur le raccourci en jeu, ou utilise ce bouton — même effet dans les deux cas.',
      capture_now: 'Capturer maintenant',
      mute_sounds_title: 'Couper les sons de capture',
      unmute_sounds_title: 'Réactiver les sons de capture',

      zone_crop: 'Cadrage du nom de zone',
      zone_crop_text: 'À refaire uniquement si les lectures s’arrêtent après un changement de résolution ou d’échelle d’interface.',
      recalibrate: 'Recalibrer…',
      crop_summary: 'cadre x{x} y{y} · {w}×{h}',

      recent_captures: 'Captures récentes',
      last_5: '5 dernières',
      upload_sent: 'envoyé',
      upload_skipped: 'ignoré',
      upload_failed: 'échec',

      notes: 'Notes',

      display_name_title: 'Nom affiché',
      display_name_text: 'Affiché sur la carte partagée quand tu entres dans une zone.',
      player_name_placeholder: 'Nom du joueur',
      edit_name_err_empty: 'Le nom ne peut pas être vide.',

      failed_status: 'Échec ({status})',
      agent_unreachable: 'Impossible de joindre l’agent local.',

      just_now: 'à l’instant',
      secs_ago: 'il y a {n}s',
      mins_ago: 'il y a {n}min',
      hours_ago: 'il y a {n}h',

      discord_invite: 'Rejoins la carte Avalatte pour le salon « {room} » : {link}',
    },
  };

  function detectLang() {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && SUPPORTED.includes(stored)) return stored;
    const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en'];
    for (const l of langs) {
      const base = (l || '').slice(0, 2).toLowerCase();
      if (SUPPORTED.includes(base)) return base;
    }
    return 'en';
  }

  let currentLang = detectLang();

  function t(key, params) {
    let str = (dict[currentLang] && dict[currentLang][key]) || dict.en[key] || key;
    if (params) {
      for (const k of Object.keys(params)) str = str.split(`{${k}}`).join(params[k]);
    }
    return str;
  }

  function applyStaticTranslations() {
    document.documentElement.lang = currentLang;
    document.querySelectorAll('[data-i18n]').forEach((elm) => {
      elm.textContent = t(elm.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((elm) => {
      elm.placeholder = t(elm.dataset.i18nPlaceholder);
    });
    document.querySelectorAll('[data-i18n-title]').forEach((elm) => {
      elm.title = t(elm.dataset.i18nTitle);
    });
    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === currentLang);
    });
    document.dispatchEvent(new CustomEvent('i18nchange'));
  }

  function setLang(lang) {
    if (!SUPPORTED.includes(lang)) return;
    currentLang = lang;
    localStorage.setItem(STORAGE_KEY, lang);
    applyStaticTranslations();
  }

  function getLang() {
    return currentLang;
  }

  window.t = t;
  window.setLang = setLang;
  window.getLang = getLang;
  window.I18N_SUPPORTED = SUPPORTED;
  window.applyI18n = applyStaticTranslations;

  document.addEventListener('DOMContentLoaded', applyStaticTranslations);
})();
