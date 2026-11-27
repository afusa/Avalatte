// Lightweight i18n shared by every page under server/static. ES module so
// app.js/graph.js/lookup.js/constants.js and the inline module scripts in
// home.html/tutorial.html can all import the same live instance — the
// browser caches modules by URL, so language state stays in sync across
// whichever of those a given page happens to load. Language is
// auto-detected from the browser on first load, then remembered in
// localStorage once the user picks one explicitly via the .lang-btn toggle
// that's expected in each page's topbar.

const STORAGE_KEY = 'avalatte:lang';
export const SUPPORTED = ['en', 'fr'];

const dict = {
  en: {
    nav_home: 'Home',
    nav_lookup: 'Lookup',
    nav_map: 'Map',
    nav_tutorial: 'Tutorial',

    home_title: 'Map the Roads of Avalon, together.',
    home_lead: "Avalatte reads a portal's timer off your screen with a single keypress and syncs it to a live shared map for your guild — no continuous scanning, no memory reading, just a hotkey. Don't want to map yourself? Just look up what's on a zone instead.",
    download_windows: 'Download for Windows',
    look_up_a_zone: 'Look up a zone',
    open_the_map: 'Open the map',
    feature1_title: 'Hotkey capture only',
    feature1_text: 'Hover a portal and press F9 (or click "Capture Now"). Nothing ever touches your screen on its own — no background scanning loop, deliberately.',
    feature2_title: 'Live shared map',
    feature2_text: "Everyone's sightings merge into one room-private graph, synced over WebSocket as your guild explores — connections, chests, resources, and who's where.",
    feature3_title: 'Zone lookup, no install',
    feature3_text: 'Not mapping yourself? Search any Roads of Avalon zone to see its chest and resource spots straight from a browser — no agent, no room, no password.',

    lookup_title: 'Zone lookup',
    lookup_sub: 'Search any Roads of Avalon zone for its chests and resource spots.<br>No room, no password, no install.',
    lookup_search_placeholder: 'Search a zone name…',
    lookup_hint: 'Start typing a zone name to search.',
    lookup_empty: 'No zones match that search.',
    nothing_tracked: 'Nothing tracked on this zone',
    n_chest: '{n} chest',
    n_chests: '{n} chests',
    n_resource_spot: '{n} resource spot',
    n_resource_spots: '{n} resource spots',
    chests: 'Chests',
    resources: 'Resources',

    switch_room: 'Switch room',
    search_zone: 'Search zone',
    add_connection: 'Add connection',
    fit_view: 'Fit view',
    toggle_timer_labels: 'Show/hide timer labels',
    export_image_title: 'Save as image',
    show_all_maps_title: 'Show all maps, including unconnected',
    close: 'Close',
    zoom_out: 'Zoom out',
    zoom_in: 'Zoom in',
    reset_view: 'Reset view',
    legend: 'Legend',
    colour: 'Colour',
    shape: 'Shape',
    resource_spots: 'Resource spots',
    jump_to_zone: 'Jump to zone…',
    room_code_placeholder: 'Room code…',
    room_password_placeholder: 'Room password…',
    join: 'Join',
    join_a_room: 'Join a room',
    join_a_room_sub: 'Only people who know the password can see this room. The first person in sets it.',
    recent_rooms: 'Recent rooms',
    from: 'From',
    to: 'To',
    closes_in: 'Closes in',
    closes_approx: 'closes ≈',
    cancel: 'Cancel',
    add_connection_btn: '+ Add connection',
    broadcast_to_room: 'Broadcast to room',
    this_is_me: 'This is me:',
    party: 'Party',
    expand: 'expand',
    compact: 'compact',
    follow: 'Follow',
    follow_none: '— none —',
    show_unconnected_maps: 'Show unconnected maps',
    auto_center: 'Auto-center on my zone',
    add_connection_from_here: 'Add connection from here',
    portals: 'Portals',

    reconnecting: 'Reconnecting…',
    live: 'Live',
    could_not_reach_server: 'Could not reach the server.',
    wrong_password: 'Wrong password for that room.',
    room_needs_password: 'This room needs a password.',
    could_not_join_room: 'Could not join that room ({status}).',
    room_password_changed: "This room's password changed — rejoin.",
    room_current: 'current',
    unknown_zone: '(unknown)',
    offline: 'offline',
    now: 'now',
    from_me: 'from me',
    go_to: 'Go to',
    no_self: '(none)',
    you_suffix: '{n} (you)',
    no_self_set: 'No self set',
    n_exit: '{n} exit',
    n_exits: '{n} exits',
    n_crew_here: '{n} crew here',
    reported_by: 'reported by {name}',
    manually_added: 'manually added',
    closes_at: 'closes {time}',
    delete_connection_title: 'Delete this connection',
    delete_connection_confirm: 'Delete the connection between {a} and {b}?',
    pick_valid_zones: 'Pick a valid zone for both From and To.',
    from_to_different: 'From and To must be different zones.',
    duration_positive: 'Duration must be greater than zero.',

    zone_blue: 'Blue zone',
    zone_yellow: 'Yellow zone',
    zone_red: 'Red zone',
    zone_black: 'Black zone',
    zone_road: 'Roads of Avalon',
    edge_60: '60m+ left',
    edge_20_60: '20–60m left',
    edge_soon: 'closing soon',
    chest_solo: 'Solo',
    chest_group: 'Group',
    chest_avalonian: 'Avalonian',
    chest_shape_chest: 'Chest',
    chest_shape_cathedral: 'Cathedral',

    n_zones_portals: '{zones} zones · {portals} portals tracked',
    n_linked: '{n} linked',
    n_online: '{online} / {total} online',

    graph_empty_filtered: 'Nothing connected to this map.\nTick "Show all maps" to see everything scouted, or pick another zone.',
    graph_empty: 'No connections mapped yet.\nOpen the map in a Roads zone in-game and hover a portal.',
    right_click_delete: 'Right-click to delete',
    chest_tooltip: 'chest — {zone}',
    you_are_here: 'You are here',

    tutorial_title: 'Installing & using the agent',
    tutorial_sub_html: 'Just want to browse zone data without installing anything? Head to <a class="accent-text" href="/lookup.html">Lookup</a> instead — these steps are for players who want to actively map and sync connections with their guild.',
    step1_title: 'Download the agent',
    step1_text: "Get the latest build from GitHub Releases. It's a self-contained Windows program — no .NET install needed.",
    step1_note: 'Windows SmartScreen may warn about an unrecognized publisher on first run — this is expected for a small unsigned tool; click "More info" → "Run anyway".',
    step2_title: 'Run it and calibrate',
    step2_text: 'Unzip the download and run <code>Avalatte.exe</code> — it sits quietly in the system tray, no console window. First launch walks you through picking a display name, then Calibrate: a countdown gives you time to switch to the game and hold still on a normal gameplay screen (the current-zone name shows there, no need to open the map), then it screenshots and lets you drag a box around it.',
    step2_note: 'Redo Calibrate any time from the dashboard (left-click the tray icon) if readings stop working after a resolution or UI-scale change.',
    step3_title: 'Configure your room',
    step3_text: "First launch asks for this as its third step (you can skip it and come back later). A room is a shared map: everyone using the same room name and password sees each other's captures live. Get both from whoever hosts your guild's room — whoever pushes or views a room first is the one who sets its password — or pick a new name and password to start one yourself. Enter them on the dashboard's Room card and hit Save any time you need to join or change rooms.",
    step4_title: 'Capture while you play',
    step4_text: 'In Albion (borderless or windowed, not exclusive fullscreen): open the world map, hover a portal, and press <code>F9</code>. That\'s it — one frame is grabbed, OCR\'d, and pushed to your guild\'s shared map. "Capture Now" on the dashboard does the same thing without needing to be at the keyboard mid-game.',
    step4_note: 'Capture is manual only, on purpose — nothing ever reads your screen until you press the hotkey. No background scanning loop, no packet sniffing, no memory reading.',
    step5_title: 'View the shared map',
    step5_text: 'Click "Open shared map" on the agent\'s dashboard, or visit the <a class="accent-text" href="/map">Map</a> page here and join your room with the same name and password. You\'ll see every connection your guild has reported, live, plus chests, resource spots, and where everyone currently is.',

    chest_avalonian_big: 'Big Avalonian chest',
    chest_avalonian_reg: 'Avalonian chest',
    chest_group_big: 'Big group chest',
    chest_group_reg: 'Group chest',
    chest_solo_big: 'Big solo chest',
    chest_solo_reg: 'Solo chest',

    dungeon_solo: 'Solo dungeon',
    dungeon_group: 'Group dungeon',
    dungeon_avalonian: 'Avalonian dungeon',

    road_tunnel_royal: 'Royal road (blue-zone portals)',
    road_tunnel_royal_red: 'Royal road (red-zone portals)',
    road_tunnel_low: 'Roads — low',
    road_tunnel_medium: 'Roads — medium',
    road_tunnel_high: 'Roads — high',
    road_tunnel_black_low: 'Roads (black-zone portals) — low',
    road_tunnel_black_medium: 'Roads (black-zone portals) — medium',
    road_tunnel_black_high: 'Roads (black-zone portals) — high',
    road_tunnel_hideout: 'Roads — hideout zone',
    road_tunnel_hideout_deep: 'Deep roads — hideout zone',
    road_tunnel_deep: 'Deep roads',
    road_tunnel_deep_raid: 'Deep roads — raid',

    zone_black_quality: 'Black zone — Quality {n}',
    zone_red: 'Red zone',
    zone_yellow: 'Yellow zone',
    zone_black_portal: 'Black zone portal',

    nearby_title: 'Nearby',
    n_hop_from: '{n} hop from {hub}',
    n_hops_from: '{n} hops from {hub}',
    this_is_a_hub: '{name} is a transport hub.',
    not_connected_to_hub: 'Not connected to a named hub.',
    static_map_note: 'Faded dots: static neighbors, 1 hop out.',
    static_map_note_detail: "Faded dots show each zone's static Royal/Outlands neighbors, one hop out. Roads of Avalon aren't shown — their far end is different every time.",

    resource_fiber: 'Fiber',
    resource_hide: 'Hide',
    resource_wood: 'Wood',
    resource_ore: 'Ore',
    resource_rock: 'Rock',

    ago_now: 'now',
    ago_mins: '{n}m ago',
    ago_hours: '{n}h ago',
  },
  fr: {
    nav_home: 'Accueil',
    nav_lookup: 'Recherche',
    nav_map: 'Carte',
    nav_tutorial: 'Tutoriel',

    home_title: 'Cartographie les Routes d’Avalon, ensemble.',
    home_lead: "Avalatte lit le minuteur d’un portail à l’écran en une seule touche et le synchronise sur une carte partagée en direct pour ta guilde — pas de scan continu, pas de lecture mémoire, juste un raccourci. Tu ne veux pas cartographier toi-même ? Consulte simplement ce qu’il y a sur une zone.",
    download_windows: 'Télécharger pour Windows',
    look_up_a_zone: 'Rechercher une zone',
    open_the_map: 'Ouvrir la carte',
    feature1_title: 'Capture par raccourci uniquement',
    feature1_text: 'Survole un portail et appuie sur F9 (ou clique sur « Capturer maintenant »). Rien ne touche jamais ton écran tout seul — pas de boucle de scan en arrière-plan, volontairement.',
    feature2_title: 'Carte partagée en direct',
    feature2_text: 'Tous les relevés fusionnent dans un graphe privé au salon, synchronisé via WebSocket à mesure que ta guilde explore — connexions, coffres, ressources et position de chacun.',
    feature3_title: 'Recherche de zone, sans installation',
    feature3_text: 'Tu ne cartographies pas toi-même ? Cherche n’importe quelle zone des Routes d’Avalon pour voir ses coffres et ses ressources directement depuis un navigateur — pas d’agent, pas de salon, pas de mot de passe.',

    lookup_title: 'Recherche de zone',
    lookup_sub: 'Cherche n’importe quelle zone des Routes d’Avalon pour ses coffres et ressources.<br>Pas de salon, pas de mot de passe, pas d’installation.',
    lookup_search_placeholder: 'Chercher un nom de zone…',
    lookup_hint: 'Commence à taper un nom de zone pour chercher.',
    lookup_empty: 'Aucune zone ne correspond à cette recherche.',
    nothing_tracked: 'Rien de suivi sur cette zone',
    n_chest: '{n} coffre',
    n_chests: '{n} coffres',
    n_resource_spot: '{n} spot de ressource',
    n_resource_spots: '{n} spots de ressources',
    chests: 'Coffres',
    resources: 'Ressources',

    switch_room: 'Changer de salon',
    search_zone: 'Chercher une zone',
    add_connection: 'Ajouter une connexion',
    fit_view: 'Ajuster la vue',
    toggle_timer_labels: 'Afficher/masquer les minuteurs',
    export_image_title: 'Enregistrer en image',
    show_all_maps_title: 'Afficher toutes les cartes, y compris non connectées',
    close: 'Fermer',
    zoom_out: 'Zoom arrière',
    zoom_in: 'Zoom avant',
    reset_view: 'Réinitialiser la vue',
    legend: 'Légende',
    colour: 'Couleur',
    shape: 'Forme',
    resource_spots: 'Spots de ressources',
    jump_to_zone: 'Aller à une zone…',
    room_code_placeholder: 'Code du salon…',
    room_password_placeholder: 'Mot de passe du salon…',
    join: 'Rejoindre',
    join_a_room: 'Rejoindre un salon',
    join_a_room_sub: 'Seules les personnes qui connaissent le mot de passe peuvent voir ce salon. La première personne à le créer définit le mot de passe.',
    recent_rooms: 'Salons récents',
    from: 'De',
    to: 'À',
    closes_in: 'Se ferme dans',
    closes_approx: 'ferme ≈',
    cancel: 'Annuler',
    add_connection_btn: '+ Ajouter une connexion',
    broadcast_to_room: 'Diffuser au salon',
    this_is_me: 'C’est moi :',
    party: 'Groupe',
    expand: 'agrandir',
    compact: 'réduire',
    follow: 'Suivre',
    follow_none: '— aucun —',
    show_unconnected_maps: 'Afficher les cartes non connectées',
    auto_center: 'Centrer automatiquement sur ma zone',
    add_connection_from_here: 'Ajouter une connexion depuis ici',
    portals: 'Portails',

    reconnecting: 'Reconnexion…',
    live: 'En direct',
    could_not_reach_server: 'Impossible de joindre le serveur.',
    wrong_password: 'Mot de passe incorrect pour ce salon.',
    room_needs_password: 'Ce salon nécessite un mot de passe.',
    could_not_join_room: 'Impossible de rejoindre ce salon ({status}).',
    room_password_changed: 'Le mot de passe de ce salon a changé — rejoins-le.',
    room_current: 'actuel',
    unknown_zone: '(inconnue)',
    offline: 'hors ligne',
    now: 'maintenant',
    from_me: 'depuis moi',
    go_to: 'Aller à',
    no_self: '(aucun)',
    you_suffix: '{n} (toi)',
    no_self_set: 'Aucun joueur défini',
    n_exit: '{n} sortie',
    n_exits: '{n} sorties',
    n_crew_here: '{n} membre(s) ici',
    reported_by: 'signalé par {name}',
    manually_added: 'ajouté manuellement',
    closes_at: 'se ferme à {time}',
    delete_connection_title: 'Supprimer cette connexion',
    delete_connection_confirm: 'Supprimer la connexion entre {a} et {b} ?',
    pick_valid_zones: 'Choisis une zone valide pour De et À.',
    from_to_different: 'De et À doivent être des zones différentes.',
    duration_positive: 'La durée doit être supérieure à zéro.',

    zone_blue: 'Zone bleue',
    zone_yellow: 'Zone jaune',
    zone_red: 'Zone rouge',
    zone_black: 'Zone noire',
    zone_road: 'Routes d’Avalon',
    edge_60: '60m+ restantes',
    edge_20_60: '20–60m restantes',
    edge_soon: 'ferme bientôt',
    chest_solo: 'Solo',
    chest_group: 'Groupe',
    chest_avalonian: 'Avalonien',
    chest_shape_chest: 'Coffre',
    chest_shape_cathedral: 'Cathédrale',

    n_zones_portals: '{zones} zones · {portals} portails suivis',
    n_linked: '{n} connecté(s)',
    n_online: '{online} / {total} en ligne',

    graph_empty_filtered: 'Rien de connecté à cette carte.\nCoche « Afficher toutes les cartes » pour tout voir, ou choisis une autre zone.',
    graph_empty: 'Aucune connexion cartographiée pour l’instant.\nOuvre la carte dans une zone des Routes en jeu et survole un portail.',
    right_click_delete: 'Clic droit pour supprimer',
    chest_tooltip: 'coffre — {zone}',
    you_are_here: 'Tu es ici',

    tutorial_title: 'Installer et utiliser l’agent',
    tutorial_sub_html: 'Tu veux juste consulter les données de zone sans rien installer ? Va plutôt à <a class="accent-text" href="/lookup.html">Recherche</a> — ces étapes sont pour les joueurs qui veulent activement cartographier et synchroniser les connexions avec leur guilde.',
    step1_title: 'Télécharger l’agent',
    step1_text: 'Récupère la dernière version depuis GitHub Releases. C’est un programme Windows autonome — pas besoin d’installer .NET.',
    step1_note: 'Windows SmartScreen peut avertir d’un éditeur non reconnu au premier lancement — c’est normal pour un petit outil non signé ; clique sur « Plus d’infos » → « Exécuter quand même ».',
    step2_title: 'Le lancer et calibrer',
    step2_text: 'Décompresse le téléchargement et lance <code>Avalatte.exe</code> — il reste discrètement dans la barre des tâches, sans fenêtre de console. Le premier lancement te guide pour choisir un nom affiché, puis Calibrer : un compte à rebours te laisse le temps de passer sur le jeu et de rester immobile sur un écran de jeu normal (le nom de la zone actuelle y est affiché, pas besoin d’ouvrir la carte), puis il prend une capture et te laisse tracer un cadre autour.',
    step2_note: 'Refais Calibrer à tout moment depuis le tableau de bord (clic gauche sur l’icône de la barre des tâches) si les lectures s’arrêtent après un changement de résolution ou d’échelle d’interface.',
    step3_title: 'Configurer ton salon',
    step3_text: "Le premier lancement te le demande comme troisième étape (tu peux passer et y revenir plus tard). Un salon est une carte partagée : tout le monde utilisant le même nom et mot de passe de salon voit les captures des autres en direct. Demande les deux à celui qui héberge le salon de ta guilde — la première personne à pousser ou consulter un salon en définit le mot de passe — ou choisis un nouveau nom et mot de passe pour en créer un toi-même. Entre-les sur la carte Salon du tableau de bord et clique sur Enregistrer chaque fois que tu dois rejoindre ou changer de salon.",
    step4_title: 'Capturer en jouant',
    step4_text: 'Dans Albion (fenêtré sans bordure ou fenêtré, pas plein écran exclusif) : ouvre la carte du monde, survole un portail, et appuie sur <code>F9</code>. C’est tout — une image est capturée, lue par OCR, et envoyée à la carte partagée de ta guilde. « Capturer maintenant » sur le tableau de bord fait la même chose sans avoir besoin d’être au clavier en pleine partie.',
    step4_note: 'La capture est manuelle uniquement, volontairement — rien ne lit jamais ton écran avant que tu appuies sur le raccourci. Pas de boucle de scan en arrière-plan, pas d’analyse de paquets, pas de lecture mémoire.',
    step5_title: 'Voir la carte partagée',
    step5_text: 'Clique sur « Ouvrir la carte partagée » sur le tableau de bord de l’agent, ou visite la page <a class="accent-text" href="/map">Carte</a> ici et rejoins ton salon avec le même nom et mot de passe. Tu verras toutes les connexions signalées par ta guilde, en direct, ainsi que les coffres, les spots de ressources et la position de chacun.',

    chest_avalonian_big: 'Grand coffre avalonien',
    chest_avalonian_reg: 'Coffre avalonien',
    chest_group_big: 'Grand coffre de groupe',
    chest_group_reg: 'Coffre de groupe',
    chest_solo_big: 'Grand coffre solo',
    chest_solo_reg: 'Coffre solo',

    dungeon_solo: 'Donjon solo',
    dungeon_group: 'Donjon de groupe',
    dungeon_avalonian: 'Donjon avalonien',

    road_tunnel_royal: 'Route royale (portails zone bleue)',
    road_tunnel_royal_red: 'Route royale (portails zone rouge)',
    road_tunnel_low: 'Routes — faible',
    road_tunnel_medium: 'Routes — moyen',
    road_tunnel_high: 'Routes — élevé',
    road_tunnel_black_low: 'Routes (portails zone noire) — faible',
    road_tunnel_black_medium: 'Routes (portails zone noire) — moyen',
    road_tunnel_black_high: 'Routes (portails zone noire) — élevé',
    road_tunnel_hideout: 'Routes — zone de repaire',
    road_tunnel_hideout_deep: 'Routes profondes — zone de repaire',
    road_tunnel_deep: 'Routes profondes',
    road_tunnel_deep_raid: 'Routes profondes — raid',

    zone_black_quality: 'Zone noire — Qualité {n}',
    zone_red: 'Zone rouge',
    zone_yellow: 'Zone jaune',
    zone_black_portal: 'Portail de zone noire',

    nearby_title: 'À proximité',
    n_hop_from: '{n} saut de {hub}',
    n_hops_from: '{n} sauts de {hub}',
    this_is_a_hub: '{name} est un point de transport majeur.',
    not_connected_to_hub: 'Non connectée à un point de transport majeur.',
    static_map_note: 'Points estompés : zones voisines, à un saut.',
    static_map_note_detail: 'Les points estompés montrent les zones royales/Terres Perdues voisines de chaque zone, à un saut. Les Routes d’Avalon n’apparaissent pas — leur sortie change à chaque fois.',

    resource_fiber: 'Fibre',
    resource_hide: 'Peau',
    resource_wood: 'Bois',
    resource_ore: 'Minerai',
    resource_rock: 'Pierre',

    ago_now: 'maintenant',
    ago_mins: 'il y a {n}min',
    ago_hours: 'il y a {n}h',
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

export function t(key, params) {
  let str = (dict[currentLang] && dict[currentLang][key]) || dict.en[key] || key;
  if (params) {
    for (const k of Object.keys(params)) str = str.split(`{${k}}`).join(params[k]);
  }
  return str;
}

// Small helper for the very common "N of a thing" pattern: picks the
// singular/plural key pair (`${base}` / `${base}s` by convention isn't used
// here since English/French pluralization differs — callers pass both keys).
export function plural(n, singularKey, pluralKey, params) {
  return t(n === 1 ? singularKey : pluralKey, { n, ...params });
}

export function getLang() {
  return currentLang;
}

export function applyStaticTranslations() {
  document.documentElement.lang = currentLang;
  document.querySelectorAll('[data-i18n]').forEach((elm) => {
    elm.textContent = t(elm.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-html]').forEach((elm) => {
    elm.innerHTML = t(elm.dataset.i18nHtml);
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

export function setLang(lang) {
  if (!SUPPORTED.includes(lang)) return;
  currentLang = lang;
  localStorage.setItem(STORAGE_KEY, lang);
  applyStaticTranslations();
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('.lang-btn');
  if (btn) setLang(btn.dataset.lang);
});

document.addEventListener('DOMContentLoaded', applyStaticTranslations);
