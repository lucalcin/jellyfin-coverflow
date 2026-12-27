'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const path = require('node:path');

// A small DOM fixture exercises the actual flip, list and gesture handlers.
// It deliberately does not stand in for visual rendering or mobile Safari.
class Node {
    constructor(tag = 'div', className = '', text = '') {
        this.tagName = tag.toUpperCase(); this.className = className; this.textContent = text;
        this.children = []; this.dataset = {}; this.style = { setProperty(key, value) { this[key] = value; } }; this.attributes = {};
        this.events = {}; this.scrollTop = 0; this.clientHeight = 250; this.offsetHeight = 60;
        this.classList = {
            contains: value => this.className.split(' ').includes(value),
            add: value => { if (!this.classList.contains(value)) this.className += ' ' + value; },
            remove: value => { this.className = this.className.split(' ').filter(name => name !== value).join(' '); },
            toggle: (value, force) => {
                const enabled = force === undefined ? !this.classList.contains(value) : force;
                this.classList[enabled ? 'add' : 'remove'](value); return enabled;
            },
        };
    }
    get isConnected() { return true; }
    append(...nodes) { nodes.forEach(node => { node.parentNode = this; this.children.push(node); }); }
    appendChild(node) { this.append(node); return node; }
    replaceChildren(...nodes) { this.children.forEach(node => { node.parentNode = null; }); this.children = []; this.append(...nodes); }
    remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter(node => node !== this); } }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, handler) { this.events[key] = handler; }
    matches(selector) {
        return selector.split(',').some(value => value.startsWith('.') ? this.classList.contains(value.slice(1))
            : value.trim().toUpperCase() === this.tagName);
    }
    closest(selector) { return this.matches(selector) ? this : this.parentNode?.closest(selector) || null; }
    querySelectorAll(selector) {
        return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    focus() { this.focused = true; }
    getBoundingClientRect() { return { top: 100, bottom: 500, height: 400 }; }
}

function runtime(storage = new Map()) {
    const timers = [];
    const deadlines = new Map();
    let deadlineId = 100000;
    const window = {
        innerWidth: 390, innerHeight: 844,
        location: { hash: '#/library?topParentId=library', search: '', origin: 'https://local.test', href: 'https://local.test/web/' },
        setTimeout(fn, delay) {
            if (delay >= 30000) { deadlines.set(++deadlineId, fn); return deadlineId; }
            timers.push(fn); return timers.length;
        }, clearTimeout(id) { deadlines.delete(id); },
        requestAnimationFrame(fn) { timers.push(fn); return timers.length; },
        removeEventListener() {}, addEventListener() {},
        localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value),
            get length() { return storage.size; }, key: index => [...storage.keys()][index] },
    };
    const document = { createElement: tag => new Node(tag), createElementNS: (namespace, tag) => new Node(tag), getElementById: () => null,
        documentElement: { getAttribute: name => name === 'lang' ? 'it' : null },
        body: { style: {} }, removeEventListener() {}, addEventListener() {} };
    const source = fs.readFileSync(path.join(__dirname, '../Jellyfin.Plugin.CoverFlow/Web/coverflow.js'), 'utf8')
        .replace('    installStyles();\n    ensureLauncher();\n    waitForApi();', `
            window.testApi = { state, renderBooks, flipCurrent, closeDetails, move, onWheel, onPointerDown,
                onPointerMove, onPointerUp, onPointerCancel,
                onKeyDown, browseFolder, showSeries, loadLibraryPage, rebuildEntries, rememberDetails,
                detailKind, formatDuration, getItemSubtitle, getPrimaryImageUrl, loadBooks, reloadSortedLibrary,
                readNativeSortRequest, getCurrentSortSettings, getLibraryView, setLibraryView,
                syncLibraryView, maybeAutoOpenRememberedLibrary, onNativeSortStorage, readNativeStoredSort,
                selectInitial, applyPendingInitial, getEntryInitial, rememberFlowSelection, getSelectionScope,
                findNativeItemPage, getNativeSettingsKey, readNativePageSettings, nativeSelectionSignature, openCoverFlow,
                language, messages, t, translated, syncLanguage, refreshTranslations, connectNativeTranslations,
                getSortFieldForLabel, nativeViewMode, setStatus, getAlbumArtist,
                getMusicView, getCatalogKey, selectLibrary, syncOpenLibrary, requestCatalog,
                musicGroupPage, entryIdentity, catalogLabel, appendUniqueItems, loadCardImage };
        `);
    vm.runInNewContext(source, { window, document, console, Date, URL, URLSearchParams, DOMParser: class {
        parseFromString() { return { body: { textContent: 'Safe plot text' }, querySelectorAll: () => [] }; }
    } });
    const api = window.testApi;
    Object.assign(api.state, {
        overlay: new Node(), stage: new Node(), heading: new Node(), title: new Node(), subtitle: new Node(),
        backButton: new Node(), status: new Node(), loadingComplete: true,
        activeLibraryId: 'library', activeCollectionType: 'music',
        api: { getCurrentUserId: () => 'user' },
    });
    return { ...api, window, document, flush() { const pending = timers.splice(0); pending.forEach(fn => fn()); },
        expireRequests() { [...deadlines.values()].forEach(fn => fn()); }, deadlines };
}

function addEntry(r, entry) {
    r.state.entries = [entry]; r.state.books = [entry]; r.state.index = 0;
    r.renderBooks();
    return r.state.cards[0];
}

function musicView(r, tab) {
    r.window.location.hash = '#/music?topParentId=library&tab=' + tab;
    r.window.location.href = r.window.location.origin + '/web/' + r.window.location.hash;
    r.state.libraryViews.library = { CollectionType: 'music', Name: 'Classica' };
    r.selectLibrary('library');
}

test('every music menu section requests its own native catalog in the active library', async () => {
    const r = runtime(); const calls = [];
    for (const [method, endpoint] of [['getItems', 'Items'], ['getAlbumArtists', 'AlbumArtists'], ['getArtists', 'Artists'], ['getGenres', 'Genres']]) {
        r.state.api[method] = async (user, options) => { calls.push({ endpoint, user, options });
            return { Items: [{ Id: endpoint, Type: 'Person', Name: endpoint }], TotalRecordCount: 1 }; };
    }
    for (const [tab, endpoint, type] of [[0, 'Items', 'MusicAlbum'], [2, 'AlbumArtists', 'MusicAlbum'],
        [3, 'Artists', 'MusicAlbum'], [4, 'Items', 'Playlist'], [5, 'Items', 'Audio'],
        [6, 'Genres', 'MusicAlbum'], [7, 'Items', 'BoxSet']]) {
        musicView(r, tab);
        const response = await r.loadLibraryPage('user', 'library', 'music', 20, 10);
        const call = calls.at(-1);
        assert.equal(call.endpoint, endpoint); assert.equal(call.options.ParentId, 'library');
        assert.equal(call.options.StartIndex, 20); assert.equal(call.options.Limit, 10);
        assert.equal(call.options.EnableTotalRecordCount, true);
        assert.equal(call.options.PersonTypes || call.options.IncludeItemTypes, type);
        if (endpoint !== 'Items') { assert.equal(response.Items[0].ecfMusicKind, r.getMusicView()); }
    }
    musicView(r, 1); await r.openCoverFlow();
    assert.equal(r.state.overlay.hidden, true); assert.equal(calls.length, 7);
});

test('artist selection uses MusicArtist IDs rather than same-name person-credit IDs', async () => {
    const r = runtime(); musicView(r, 3);
    r.state.api.getPeople = async () => { throw new Error('Persons is not the native music artist catalog'); };
    r.state.api.getArtists = async () => ({ Items: [{ Id: 'native-artist', Name: 'Bach', Type: 'MusicArtist' }], TotalRecordCount: 1 });
    await r.loadBooks(false, 'native-artist');
    assert.equal(r.state.entries[r.state.index].Id, 'native-artist');
    assert.equal(r.state.reordering, false); assert.equal(r.state.stage.classList.contains('is-locating'), false);
    assert.equal(r.state.title.textContent, 'Bach');
});

test('remembered music can open before library discovery without querying albums for an artist ID', async () => {
    const r = runtime();
    r.window.location.hash = '#/music?topParentId=library&collectionType=music&tab=3';
    r.window.location.href = r.window.location.origin + '/web/' + r.window.location.hash;
    r.state.libraryViews = {}; r.state.activeLibraryId = null; r.state.activeCollectionType = '';
    r.state.api.getItems = async () => { throw new Error('No generic catalog during music discovery'); };
    r.state.api.getArtists = async () => ({ Items: [{ Id: 'native', Name: 'Bach', Type: 'MusicArtist' }], TotalRecordCount: 1 });
    r.state.overlay.hidden = true;
    const scope = r.getSelectionScope(); r.state.selectionAnchors[scope] = { id: 'native', scope, parentId: 'library' };
    await r.openCoverFlow();
    assert.equal(r.state.activeCollectionType, 'music'); assert.equal(r.state.entries[0].Id, 'native');
    assert.equal(r.state.title.textContent, 'Bach'); assert.equal(r.state.reordering, false);
});

test('late library discovery corrects an already-open unknown library type', async () => {
    const r = runtime(); r.state.activeCollectionType = ''; r.state.activeCatalogKey = 'items';
    r.state.libraryViews.library = { CollectionType: 'music' };
    r.state.api.getItems = async (user, q) => {
        assert.equal(q.IncludeItemTypes, 'MusicAlbum'); return { Items: [{ Id: 'album', Type: 'MusicAlbum', Name: 'Album' }], TotalRecordCount: 1 };
    };
    // The generic library route gains its music context from discovery.
    r.syncOpenLibrary(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.state.activeCollectionType, 'music'); assert.equal(r.state.activeCatalogKey, 'music:albums');
    assert.equal(r.state.entries[0].Id, 'album');
});

test('a cold-open missing selection clears recovery labels and enables an explicit catalog retry', async () => {
    const r = runtime(); musicView(r, 3); r.state.catalogRetryButton = new Node('button');
    r.state.api.getArtists = async () => ({ Items: [{ Id: 'native', Name: 'Bach', Type: 'MusicArtist' }], TotalRecordCount: 1 });
    await r.loadBooks(false, 'old-person-credit');
    assert.equal(r.state.entries.length, 0); assert.equal(r.state.reordering, false);
    assert.equal(r.state.stage.classList.contains('is-locating'), false);
    assert.equal(r.state.title.textContent, 'Classica');
    assert.doesNotMatch(r.state.subtitle.textContent, /Caricamento/);
    assert.match(r.state.status.textContent, /non è disponibile/);
    assert.equal(r.state.catalogRetryButton.hidden, false);
    await r.loadBooks(false);
    assert.equal(r.state.entries[0].Id, 'native'); assert.equal(r.state.catalogRetryButton.hidden, true);
});

test('an initial request failure exits loading and can retry without a full browser reload', async () => {
    const r = runtime(); musicView(r, 2); r.state.catalogRetryButton = new Node('button');
    r.state.api.getAlbumArtists = async () => { throw new Error('Network failed'); };
    await r.loadBooks(false, 'artist');
    assert.equal(r.state.loadingComplete, true); assert.equal(r.state.title.textContent, 'Classica');
    assert.equal(r.state.reordering, false); assert.equal(r.state.catalogRetryButton.hidden, false);
    r.state.api.getAlbumArtists = async () => ({ Items: [{ Id: 'artist', Name: 'Bach', Type: 'MusicArtist' }], TotalRecordCount: 1 });
    await r.loadBooks(false, 'artist');
    assert.equal(r.state.title.textContent, 'Bach'); assert.equal(r.state.catalogRetryButton.hidden, true);
});

test('artist and genre drill-downs filter albums, rather than treating names as parent folders', async () => {
    const r = runtime(); const calls = [];
    r.state.api.getItems = async (user, q) => { calls.push(q); return { Items: [], TotalRecordCount: 0 }; };
    musicView(r, 2);
    const person = { Id: 'composer', Type: 'Person', Name: 'Bach', ecfMusicKind: 'albumartists' };
    await r.musicGroupPage(person, 0, 100);
    assert.equal(calls.at(-1).ParentId, 'library'); assert.equal(calls.at(-1).PersonIds, 'composer');
    assert.equal(calls.at(-1).PersonTypes, 'AlbumArtist'); assert.equal(calls.at(-1).IncludeItemTypes, 'MusicAlbum');
    await r.musicGroupPage({ ...person, ecfMusicKind: 'artists' }, 0, 100);
    assert.equal(calls.at(-1).PersonTypes, 'Artist');
    await r.musicGroupPage({ Id: 'legacy', Type: 'MusicArtist', ecfMusicKind: 'albumartists' }, 0, 100);
    assert.equal(calls.at(-1).AlbumArtistIds, 'legacy'); assert.equal(calls.at(-1).PersonIds, undefined);
    await r.musicGroupPage({ Id: 'classical', Type: 'MusicGenre', ecfMusicKind: 'genres' }, 0, 100);
    assert.equal(calls.at(-1).GenreIds, 'classical'); assert.equal(calls.at(-1).ParentId, 'library');
});

test('switching music sections keeps separate selections and ignores late album responses', async () => {
    const r = runtime(); let release;
    musicView(r, 0); const albumScope = r.getSelectionScope();
    addEntry(r, { Id: 'album', Type: 'MusicAlbum', Name: 'Album' }); r.rememberFlowSelection();
    r.state.api.getItems = () => new Promise(resolve => { release = resolve; });
    const pending = r.loadBooks(true);
    musicView(r, 2); const artistScope = r.getSelectionScope();
    assert.notEqual(albumScope, artistScope);
    r.state.api.getAlbumArtists = async () => ({ Items: [{ Id: 'person', Type: 'Person', Name: 'Bach' }], TotalRecordCount: 1 });
    await r.loadBooks(); release({ Items: [{ Id: 'album', Type: 'MusicAlbum' }], TotalRecordCount: 1 }); await pending;
    assert.equal(r.state.entries[0].Id, 'person'); assert.equal(r.state.entries[0].ecfMusicKind, 'albumartists');
    assert.equal(r.state.selectionAnchors[albumScope].id, 'album');
    assert.equal(r.state.selectionAnchors[artistScope].id, 'person');
    assert.equal(r.state.reordering, false);
});

test('artist native-page restoration uses native MusicArtist IDs and ignores album traffic', async () => {
    const r = runtime(); musicView(r, 2);
    const scope = r.getSelectionScope();
    r.readNativeSortRequest({ name: 'https://local.test/Artists/AlbumArtists?parentId=library&limit=10&startIndex=0', startTime: 2 });
    r.readNativeSortRequest({ name: 'https://local.test/Items?parentId=library&includeItemTypes=MusicAlbum&sortBy=DateCreated&sortOrder=Descending', startTime: 3 });
    assert.equal(r.state.nativeQueries[scope].__ecfCatalog, 'albumartists');
    assert.equal(r.getCurrentSortSettings().by, 'SortName');
    const people = Array.from({ length: 11 }, (_, i) => ({ Id: i === 10 ? 'two' : 'person-' + i, Type: 'Person' }));
    r.state.api.getAlbumArtists = async (user, q) => ({ Items: people.slice(q.startindex, q.startindex + q.limit), TotalRecordCount: 11 });
    const result = await r.findNativeItemPage({ id: 'two', scope }, r.state.nativeQueries[scope], { StartIndex: 0 }, () => true);
    assert.equal(result.startIndex, 10);
});

test('native music sort settings cannot leak across Album, Songs and Artists sections', () => {
    const storage = new Map([
        ['albums - library', JSON.stringify({ SortBy: ['AlbumArtist', 'SortName'], SortOrder: 'Descending' })],
        ['songs - library', JSON.stringify({ SortBy: ['DateCreated', 'SortName'], SortOrder: 'Ascending' })],
    ]);
    const r = runtime(storage); musicView(r, 5); r.state.overlay.hidden = true;
    assert.equal(r.readNativeStoredSort('albums - library'), null);
    assert.equal(r.readNativeStoredSort('songs - library').by, 'DateCreated,SortName');
    r.onNativeSortStorage({ key: 'songs - library' });
    musicView(r, 0); assert.equal(r.getCurrentSortSettings().by, 'SortName');
    r.onNativeSortStorage({ key: 'albums - library' }); assert.equal(r.getCurrentSortSettings().by, 'AlbumArtist,SortName');
    musicView(r, 5); assert.equal(r.getCurrentSortSettings().by, 'DateCreated,SortName');
    musicView(r, 2); assert.equal(r.getCurrentSortSettings().by, 'SortName');
});

test('playlists preserve stored sequence and repeated tracks with distinct playlist item IDs', async () => {
    const r = runtime(); musicView(r, 4); let request;
    const tracks = [{ Id: 'track', PlaylistItemId: 'first', Type: 'Audio', Name: 'Song' },
        { Id: 'other', PlaylistItemId: 'second', Type: 'Audio', Name: 'Other' },
        { Id: 'track', PlaylistItemId: 'third', Type: 'Audio', Name: 'Song again' }];
    r.state.api.getUrl = (route, options) => { request = { route, options }; return route; };
    r.state.api.getJSON = async () => ({ Items: tracks, TotalRecordCount: 3 });
    r.browseFolder({ Id: 'playlist', Name: 'Favorites', Type: 'Playlist' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(request.route, 'Playlists/playlist/Items'); assert.equal(request.options.UserId, 'user');
    assert.equal(request.options.ParentId, undefined);
    assert.deepEqual(Array.from(r.state.entries, r.entryIdentity), ['track:first', 'other:second', 'track:third']);
    r.state.index = 2; r.rebuildEntries(); assert.equal(r.state.index, 2);
    assert.equal(new Set(r.state.cards.map(card => card.dataset.entryKey)).size, 3);
});

test('both artist sections use person portraits and keep a silhouette when the portrait is missing', async () => {
    const r = runtime(); let calls = 0;
    r.state.api.getItems = async () => { calls++; return { Items: [{ Id: 'artwork' }] }; };
    const original = r.document.createElement; const images = [];
    r.document.createElement = tag => { const node = original(tag); if (tag === 'img') images.push(node); return node; };
    for (const [tab, kind] of [[2, 'albumartists'], [3, 'artists']]) {
        musicView(r, tab);
        const card = addEntry(r, { Id: 'person', Type: 'Person', IsFolder: true, Name: 'Bach & Sons?', ecfMusicKind: kind });
        r.loadCardImage(card, r.state.entries[0]);
        const image = images.at(-1);
        assert.match(image.src, /\/Persons\/Bach%20-%20Sons-\/Images\/Primary/);
        assert.equal(card.querySelector('.ecf-card-placeholder').children[0].tagName, 'SVG');
        const before = images.length; await image.events.error();
        assert.equal(images.length, before); assert.equal(calls, 0);
        assert.equal(card.querySelector('.ecf-cover-surface').children[0].className, 'ecf-card-placeholder');
        image.events.load(); assert.equal(card.querySelector('.ecf-cover-surface').children[0], image);
    }
});

test('native MusicArtist cards use the artist image ID, never a person-name or album image', async () => {
    const r = runtime(); musicView(r, 3); const original = r.document.createElement; const images = [];
    r.document.createElement = tag => { const node = original(tag); if (tag === 'img') images.push(node); return node; };
    r.state.api.getItems = async () => { throw new Error('No album fallback for artist portraits'); };
    const entry = { Id: 'native-artist', Name: 'Bach', Type: 'MusicArtist', ecfMusicKind: 'artists' };
    const card = addEntry(r, entry); r.loadCardImage(card, entry);
    const image = images.at(-1); assert.match(image.src, /\/Items\/native-artist\/Images\/Primary/);
    await image.events.error(); assert.equal(images.at(-1), image);
});

test('genre and playlist artwork can still use a representative album or track', async () => {
    const r = runtime(); musicView(r, 6); let options;
    r.state.api.getItems = async (user, q) => { options = q; return { Items: [{ Id: 'artwork' }] }; };
    const original = r.document.createElement; const images = [];
    r.document.createElement = tag => { const node = original(tag); if (tag === 'img') images.push(node); return node; };
    const card = addEntry(r, { Id: 'genre', Type: 'MusicGenre', Name: 'Classical', ecfMusicKind: 'genres' });
    r.loadCardImage(card, r.state.entries[0]); await images.at(-1).events.error();
    assert.equal(options.GenreIds, 'genre'); assert.equal(options.ParentId, 'library');
    assert.match(images.at(-1).src, /\/Items\/artwork\/Images\/Primary/);
});

test('stalled catalog requests time out once and clear the recovering-selection state', async () => {
    const r = runtime(); musicView(r, 2);
    addEntry(r, { Id: 'person', Type: 'Person', Name: 'Bach', ecfMusicKind: 'albumartists' });
    let calls = 0; r.state.api.getAlbumArtists = () => { calls++; return new Promise(() => {}); };
    const pending = r.loadBooks(true); r.expireRequests(); await pending;
    assert.equal(calls, 1); assert.equal(r.state.reordering, false); assert.equal(r.deadlines.size, 0);
    assert.equal(r.state.entries[0].Id, 'person'); assert.equal(r.state.status.classList.contains('is-error'), true);
});

test('non-progressing catalog pages stop instead of endlessly restoring a missing artist', async () => {
    const r = runtime(); musicView(r, 2); let calls = 0;
    addEntry(r, { Id: 'missing', Name: 'Missing', Type: 'Person', ecfMusicKind: 'albumartists' });
    r.state.api.getAlbumArtists = async () => { calls++; return { Items: [{ Id: 'same', Type: 'Person' }], TotalRecordCount: 1000 }; };
    await r.loadBooks(true);
    assert.equal(calls, 2); assert.equal(r.state.entries[0].Id, 'missing'); assert.equal(r.state.reordering, false);
});

function nativeTranslations(r, locale = 'en-us') {
    const dictionaries = {
        'en-us': { HeaderTracks: 'Tracks', LabelFolder: 'Folder', Overview: 'Overview', Season: 'Season',
            OptionSpecialEpisode: 'Specials', ValueOneSong: '1 song', ValueSongCount: '{0} songs',
            ValueMinutes: '{0} min', ItemCount: '{0} items', Items: 'Items',
            AlbumArtist: 'Album Artist', GridView: 'Grid View', ListView: 'List View' },
        de: { HeaderTracks: 'Titel', LabelFolder: 'Ordner', Overview: 'Übersicht', Season: 'Staffel',
            OptionSpecialEpisode: 'Extras', ValueOneSong: '1 Lied', ValueSongCount: '{0} Lieder',
            ValueMinutes: '{0} Min.', ItemCount: '{0} Einträge', Items: 'Einträge',
            AlbumArtist: 'Albuminterpret', GridView: 'Rasteransicht', ListView: 'Listenansicht' },
    };
    let current = locale;
    const native = {
        getCurrentLocale: () => current,
        translate(key, ...args) {
            let text = dictionaries[current]?.[key] || dictionaries['en-us'][key] || key;
            args.forEach((arg, index) => { text = text.replaceAll('{' + index + '}', arg.toLocaleString(current)); });
            return text;
        },
        loadStrings: async () => {},
    };
    r.document.documentElement.getAttribute = key => key === 'lang' ? current : null;
    r.language.native = native;
    r.language.ready = true;
    r.syncLanguage();
    return { native, dictionaries, change(value) { current = value; r.syncLanguage(); } };
}

test('native translations and singular counts update an open back without replacing cards or losing scroll', async () => {
    const r = runtime(); const translations = nativeTranslations(r);
    const card = addEntry(r, { Id: 'album', Name: 'Original title', Type: 'MusicAlbum' });
    r.state.api.getItems = async () => ({ Items: [{ Id: 'track', Name: 'Original track', IndexNumber: 1 }], TotalRecordCount: 1 });
    await r.flipCurrent(r.state.entries[0], card);
    const back = card.querySelector('.ecf-back'); const body = back.querySelector('.ecf-back-body');
    const row = body.querySelector('.ecf-detail-row'); body.scrollTop = 91; row.focus();
    assert.equal(back.querySelector('.ecf-back-kicker').textContent, 'Tracks');
    assert.match(back.querySelector('.ecf-back-meta').textContent, /1 song/);
    translations.change('de');
    assert.equal(back.querySelector('.ecf-back-kicker').textContent, 'Titel');
    assert.match(back.querySelector('.ecf-back-meta').textContent, /1 Lied/);
    assert.equal(r.state.cards[0], card); assert.equal(r.state.detailCard, card);
    assert.equal(body.querySelector('.ecf-detail-row'), row); assert.equal(row.focused, true);
    assert.equal(body.scrollTop, 91); assert.equal(r.state.title.textContent, 'Original title');
    assert.equal(row.querySelector('.ecf-detail-name').textContent, 'Original track');
});

test('Jellyfin translated labels also identify sort fields and legacy native view rows', () => {
    const r = runtime(); nativeTranslations(r, 'de');
    assert.equal(r.getSortFieldForLabel('Albuminterpret'), 'AlbumArtist,SortName');
    assert.equal(r.nativeViewMode('Rasteransicht'), 'grid');
    assert.equal(r.nativeViewMode('Listenansicht'), 'list');
});

test('locale fallback never displays an internal key and missing native translations remain usable', () => {
    const r = runtime(); const translations = nativeTranslations(r, 'xx');
    assert.equal(r.t('songs'), 'Tracks');
    assert.equal(r.t('toggle'), 'Toggle CoverFlow');
    r.language.native = null; r.syncLanguage();
    assert.equal(r.t('season'), 'Season');
    translations.change('it');
    assert.equal(r.t('toggle'), 'Attiva o disattiva CoverFlow');
});

test('locale refresh preserves transient errors and discards detached translated nodes', () => {
    const r = runtime(); const translations = nativeTranslations(r);
    addEntry(r, { Id: 'item', Name: 'Title' }); r.setStatus('sortError', true);
    const detached = new Node(); Object.defineProperty(detached, 'isConnected', { value: false });
    r.translated(detached, 'songs'); translations.change('it');
    assert.match(r.state.status.textContent, /Riordinamento non completato/);
    assert.equal(r.state.status.classList.contains('is-error'), true);
    assert.equal(r.language.nodes.has(detached), false);
});

test('the optional webpack bridge discovers only the native translator without fixed module IDs', () => {
    const r = runtime(); const { native } = nativeTranslations(r);
    r.language.native = null; r.language.nextAttempt = 0;
    const requested = [];
    const requireNative = id => { requested.push(id); return { renamedExport: native }; };
    requireNative.m = {
        78123: function nativeFactory() { return 'Translation dictionary is empty. getCurrentLocale'; },
        99871: function unrelatedFactory() { throw new Error('must not execute unrelated module'); },
    };
    r.window.webpackChunk = [];
    r.window.webpackChunk.push = packet => packet[2](requireNative);
    r.connectNativeTranslations();
    assert.equal(r.language.native, native); assert.deepEqual(requested, ['78123']);
});

test('a changed or ambiguous native bundle leaves the fallback active', () => {
    const r = runtime(); r.language.nextAttempt = 0;
    let executed = false;
    const requireNative = () => { executed = true; throw new Error('ambiguous factory must not run'); };
    const factory = function ambiguous() { return 'Translation dictionary is empty. getCurrentLocale'; };
    requireNative.m = { 1: factory, 2: factory };
    r.window.webpackChunk = []; r.window.webpackChunk.push = packet => packet[2](requireNative);
    r.connectNativeTranslations();
    assert.equal(executed, false); assert.equal(r.language.native, null);
    assert.equal(r.t('retry'), 'Riprova');
});

test('the alphabet jumps by SortName, normalizes accents, handles # and keeps the catalog intact', () => {
    const r = runtime();
    const entries = [{ Id: 'a', Name: 'The Apple', SortName: 'Apple' }, { Id: 'e', Name: 'Élan' }, { Id: 'n', Name: '2001' }];
    r.state.books = entries; r.state.entries = entries; r.state.index = 0; r.renderBooks();
    r.selectInitial('E'); assert.equal(r.state.entries[r.state.index].Id, 'e');
    r.selectInitial('#'); assert.equal(r.state.entries[r.state.index].Id, 'n');
    r.selectInitial('A'); assert.equal(r.state.entries[r.state.index].Id, 'a');
    assert.equal(r.state.entries, entries); assert.equal(r.state.entries.length, 3);
    assert.equal(r.getEntryInitial(entries[0]), 'A');
});

test('an initial requested before its page is loaded is applied once and not on every append', () => {
    const r = runtime(); r.state.loadingComplete = false;
    addEntry(r, { Id: 'a', Name: 'Apple' }); r.selectInitial('Z');
    assert.equal(r.state.pendingInitial, 'Z');
    r.state.books = [{ Id: 'a', Name: 'Apple' }, { Id: 'z', Name: 'Zebra' }];
    r.rebuildEntries(); r.renderBooks();
    assert.equal(r.state.entries[r.state.index].Id, 'z'); assert.equal(r.state.pendingInitial, null);
    r.move(-1); r.state.books.push({ Id: 'z2', Name: 'Zorro' }); r.rebuildEntries(); r.renderBooks();
    assert.equal(r.state.entries[r.state.index].Id, 'a');
});

test('entering CoverFlow finds the native selected ID beyond the first page', async () => {
    const r = runtime(); const entries = Array.from({ length: 650 }, (_, n) => ({ Id: 'item-' + n, Name: 'Item ' + n }));
    r.state.api.getItems = async (user, q) => ({ Items: entries.slice(q.StartIndex, q.StartIndex + q.Limit), TotalRecordCount: entries.length });
    await r.loadBooks(false, 'item-610');
    assert.equal(r.state.entries[r.state.index].Id, 'item-610'); assert.equal(r.state.index, 610);
});

test('native selection lookup uses the native filters and finds the exact target page', async () => {
    const r = runtime(); const entries = Array.from({ length: 630 }, (_, n) => ({ Id: 'item-' + n }));
    const query = { parentid: 'library', limit: '100', sortby: 'SortName', sortorder: 'Ascending', genres: 'Comedy' };
    const settings = { SortBy: ['SortName'], SortOrder: 'Ascending', Filters: { Genres: ['Comedy'] } };
    const calls = [];
    r.state.api.getItems = async (user, q) => {
        calls.push(q); assert.equal(q.genres, 'Comedy');
        return { Items: entries.slice(q.startindex, q.startindex + q.limit), TotalRecordCount: entries.length };
    };
    const page = await r.findNativeItemPage({ id: 'item-610' }, query, settings, () => true);
    assert.equal(page.startIndex, 600); assert.equal(page.firstId, 'item-600');
    assert.deepEqual(calls.map(q => q.startindex), [0, 500]);
    assert.equal(query.limit, '100'); assert.deepEqual(settings.Filters, { Genres: ['Comedy'] });
});

test('a conflicting native letter is cleared without discarding other filters', async () => {
    const r = runtime();
    r.state.api.getItems = async (user, q) => {
        assert.equal(q.namestartswith, undefined); assert.equal(q.genres, 'Drama');
        return { Items: [{ Id: 'apple' }], TotalRecordCount: 1 };
    };
    const page = await r.findNativeItemPage({ id: 'apple', entry: { Name: 'Apple' } },
        { limit: '100', namestartswith: 'T', genres: 'Drama' }, { Alphabet: 'T' }, () => true);
    assert.equal(page.clearAlphabet, true); assert.equal(page.startIndex, 0);
});

test('selection anchors remain separate for identical libraries with different parent folders', () => {
    const r = runtime(); r.state.folderId = 'folder-a'; addEntry(r, { Id: 'a', Name: 'A' });
    const a = r.rememberFlowSelection();
    r.state.folderId = 'folder-b'; addEntry(r, { Id: 'b', Name: 'B' });
    const b = r.rememberFlowSelection();
    assert.notEqual(a.scope, b.scope); assert.equal(r.state.selectionAnchors[a.scope].id, 'a');
    assert.equal(r.state.selectionAnchors[b.scope].id, 'b');
});

test('a missing or cancelled native target never falls back to the first item', async () => {
    const r = runtime(); const settings = { Filters: { Genres: ['Drama'] } };
    r.state.api.getItems = async () => ({ Items: [{ Id: 'different' }], TotalRecordCount: 1 });
    assert.equal(await r.findNativeItemPage({ id: 'missing' }, { limit: '100' }, settings, () => true), null);
    assert.equal(await r.findNativeItemPage({ id: 'different' }, { limit: '100' }, settings, () => false), null);
    assert.deepEqual(settings.Filters, { Genres: ['Drama'] });
});

test('pagination snapshots update even when a later preference event invalidates old sort responses', () => {
    const r = runtime(); r.state.overlay.hidden = true; r.state.sortRequestSince.library = 100;
    r.readNativeSortRequest({ startTime: 30, name: 'https://local.test/Items?parentId=library&startIndex=100&limit=50&sortBy=SortName&sortOrder=Ascending&api_key=redacted' });
    const query = r.state.nativeQueries[r.getSelectionScope()];
    assert.equal(query.startindex, '100'); assert.equal(query.limit, '50'); assert.equal(query.api_key, undefined);
    r.readNativeSortRequest({ startTime: 20, name: 'https://local.test/Items?parentId=library&startIndex=0&limit=10&sortBy=SortName&sortOrder=Ascending' });
    assert.equal(r.state.nativeQueries[r.getSelectionScope()].startindex, '100');
});

test('a newer native filter change cancels an in-flight page restoration', () => {
    const storage = new Map(); const r = runtime(storage); r.state.overlay.hidden = true;
    const settings = { SortBy: ['SortName'], SortOrder: 'Ascending', Filters: { Genres: ['Comedy'] } };
    r.state.nativeSelectionJob = { key: 'movies - library', signature: r.nativeSelectionSignature(settings) };
    storage.set('movies - library', JSON.stringify({ ...settings, Filters: { Genres: ['Drama'] } }));
    r.onNativeSortStorage({ key: 'movies - library' });
    assert.equal(r.state.nativeSelectionJob, null);
});

test('hidden background CoverFlow rendering cannot overwrite a newer native selection', () => {
    const r = runtime(); addEntry(r, { Id: 'old' });
    const scope = r.getSelectionScope(); r.state.selectionAnchors[scope] = { id: 'new', scope };
    r.state.overlay.hidden = true; r.renderBooks();
    assert.equal(r.state.selectionAnchors[scope].id, 'new');
});

test('reopening during a pending reorder supersedes it with the native selected item', async () => {
    const r = runtime(); const a = { Id: 'a' }, b = { Id: 'b' };
    r.state.books = [a, b]; r.state.entries = r.state.books; r.renderBooks();
    let release; let calls = 0;
    r.state.api.getItems = () => ++calls === 1 ? new Promise(resolve => { release = resolve; })
        : Promise.resolve({ Items: [b, a], TotalRecordCount: 2 });
    const old = r.reloadSortedLibrary({ by: 'SortName', order: 'Ascending' });
    r.state.overlay.hidden = true;
    const scope = r.getSelectionScope(); r.state.selectionAnchors[scope] = { id: 'b', scope, parentId: 'library' };
    await r.openCoverFlow();
    release({ Items: [a, b], TotalRecordCount: 2 }); await old;
    assert.equal(r.state.entries[r.state.index].Id, 'b'); assert.equal(calls, 2);
});

test('CoverFlow, list and grid preferences are saved independently and survive reload', () => {
    const storage = new Map(); const r = runtime(storage);
    r.setLibraryView('tv', 'coverflow'); r.setLibraryView('comics', 'coverflow');
    r.setLibraryView('photos', 'list'); r.setLibraryView('movies', 'grid');
    const fresh = runtime(storage);
    assert.equal(fresh.getLibraryView('tv'), 'coverflow');
    assert.equal(fresh.getLibraryView('comics'), 'coverflow');
    assert.equal(fresh.getLibraryView('photos'), 'list');
    assert.equal(fresh.getLibraryView('movies'), 'grid');
    assert.equal(fresh.getLibraryView('untouched'), null);
    const legacy = JSON.parse(storage.get('effecta-coverflow-libraries:server:user'));
    assert.deepEqual(legacy, { tv: true, comics: true });
});

test('existing boolean CoverFlow choices migrate without interpreting native views as enabled', () => {
    const storage = new Map([['effecta-coverflow-libraries:server:user', JSON.stringify({ tv: true, photos: false })]]);
    const r = runtime(storage);
    assert.equal(r.getLibraryView('tv'), 'coverflow'); assert.equal(r.getLibraryView('photos'), null);
    r.setLibraryView('tv', 'list');
    assert.equal(runtime(storage).getLibraryView('tv'), 'list');
    assert.equal(JSON.parse(storage.get('effecta-coverflow-libraries:server:user')).tv, undefined);
});

test('preferences are scoped to the account and malformed browser storage is harmless', () => {
    const storage = new Map([['effecta-coverflow-libraries:server:user:views', '[]']]);
    const r = runtime(storage); r.setLibraryView('tv', 'coverflow');
    r.state.api.getCurrentUserId = () => 'another-user';
    assert.equal(r.getLibraryView('tv'), null);
    r.setLibraryView('tv', 'grid');
    r.state.api.getCurrentUserId = () => 'user';
    assert.equal(r.getLibraryView('tv'), 'coverflow');
});

test('switching from CoverFlow to a native-view library closes it without changing either preference', () => {
    const r = runtime(); r.setLibraryView('library', 'coverflow'); r.setLibraryView('photos', 'list');
    r.syncLibraryView(); r.state.overlay.hidden = false;
    r.window.location.hash = '#/library?topParentId=photos'; r.window.location.href += '#photos';
    r.syncLibraryView();
    assert.equal(r.state.overlay.hidden, true);
    assert.equal(r.getLibraryView('photos'), 'list'); assert.equal(r.getLibraryView('library'), 'coverflow');
    r.state.lastAutoOpenRoute = 'old-route';
    r.window.location.hash = '#/library?topParentId=library'; r.window.location.href += '#library';
    r.syncLibraryView(); assert.equal(r.state.lastAutoOpenRoute, null);
});

test('a delayed auto-open is cancelled when navigating away from the remembered library', () => {
    const r = runtime(); r.state.overlay.hidden = true; r.setLibraryView('library', 'coverflow');
    r.maybeAutoOpenRememberedLibrary();
    r.window.location.hash = '#/library?topParentId=photos'; r.window.location.href += '#photos';
    r.flush(); assert.equal(r.state.overlay.hidden, true);
});

test('switching accounts closes the previous view and invalidates its cached catalog', () => {
    const r = runtime(); r.syncLibraryView(); r.state.overlay.hidden = false;
    r.state.books = [{ Id: 'private-album' }]; r.state.entries = r.state.books;
    const generation = r.state.loadGeneration;
    r.state.api.getCurrentUserId = () => 'new-user';
    r.syncLibraryView();
    assert.equal(r.state.overlay.hidden, true); assert.equal(r.state.books.length, 0);
    assert.equal(r.state.activeLibraryId, null); assert.ok(r.state.loadGeneration > generation);
});

test('Escape closes this visit without erasing the saved CoverFlow preference', () => {
    const r = runtime(); r.setLibraryView('library', 'coverflow'); r.syncLibraryView();
    r.state.overlay.hidden = false;
    r.onKeyDown({ key: 'Escape', target: new Node(), preventDefault() {} });
    assert.equal(r.state.overlay.hidden, true); assert.equal(r.getLibraryView('library'), 'coverflow');
    r.maybeAutoOpenRememberedLibrary(); r.flush(); assert.equal(r.state.overlay.hidden, true);
});

test('sorting keeps the exact album and its existing card while scanning later pages', async () => {
    const r = runtime();
    const card = addEntry(r, { Id: 'swan', Type: 'MusicAlbum', Name: 'Il lago dei cigni' });
    const catalog = Array.from({ length: 700 }, (_, i) => ({ Id: 'album-' + i, Type: 'MusicAlbum' }));
    catalog[620] = r.state.entries[0];
    const calls = []; let release;
    r.state.api.getItems = async (user, options) => {
        calls.push(options);
        if (options.StartIndex === 80) { await new Promise(resolve => { release = resolve; }); }
        return { Items: catalog.slice(options.StartIndex, options.StartIndex + options.Limit), TotalRecordCount: catalog.length };
    };
    const loading = r.reloadSortedLibrary({ by: 'AlbumArtist,SortName', order: 'Ascending' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.state.entries[r.state.index].Id, 'swan');
    assert.equal(r.state.cards[r.state.index], card);
    assert.match(r.state.status.textContent, /Caricamento/);
    release(); await loading;
    assert.equal(r.state.index, 620); assert.equal(r.state.entries[620].Id, 'swan');
    assert.equal(r.state.cards[620], card); assert.equal(r.state.reordering, false);
    assert.deepEqual(calls.map(call => call.StartIndex), [0, 80, 580]);
    assert.equal(calls.every(call => call.SortBy === 'AlbumArtist,SortName' && call.SortOrder === 'Ascending'), true);
});

test('a selected item beyond the normal 5000-item window is not replaced', async () => {
    const r = runtime(); addEntry(r, { Id: 'anchor', Type: 'MusicAlbum' });
    const catalog = Array.from({ length: 5200 }, (_, i) => ({ Id: 'item-' + i })); catalog[5100] = r.state.entries[0];
    r.state.api.getItems = async (user, q) => ({ Items: catalog.slice(q.StartIndex, q.StartIndex + q.Limit), TotalRecordCount: catalog.length });
    await r.reloadSortedLibrary({ by: 'SortName', order: 'Descending' });
    assert.equal(r.state.index, 5100); assert.equal(r.state.entries[5100].Id, 'anchor');
    assert.equal(r.state.loadingComplete, true);
});

test('a newer sort wins even when the previous request finishes later', async () => {
    const r = runtime(); const album = { Id: 'same', Type: 'MusicAlbum' }; addEntry(r, album);
    let release;
    r.state.api.getItems = (user, q) => q.SortOrder === 'Ascending'
        ? new Promise(resolve => { release = resolve; })
        : Promise.resolve({ Items: [{ Id: 'other' }, album], TotalRecordCount: 2 });
    const old = r.reloadSortedLibrary({ by: 'AlbumArtist,SortName', order: 'Ascending' });
    await r.reloadSortedLibrary({ by: 'AlbumArtist,SortName', order: 'Descending' });
    release({ Items: [album], TotalRecordCount: 1 }); await old;
    assert.equal(r.state.index, 1); assert.equal(r.state.entries[1].Id, 'same');
    assert.equal(r.state.activeSortOrder, 'Descending');
});

test('missing anchors leave the previous catalog and selection intact', async () => {
    const r = runtime(); addEntry(r, { Id: 'missing' }); const previous = r.state.books;
    r.state.api.getItems = async () => ({ Items: [{ Id: 'different' }], TotalRecordCount: 1 });
    await r.reloadSortedLibrary({ by: 'SortName', order: 'Descending' });
    assert.equal(r.state.books, previous); assert.equal(r.state.entries[0].Id, 'missing');
    assert.equal(r.state.reordering, false); assert.match(r.state.status.textContent, /mantenuta la selezione/);
});

test('native sort requests are scoped per library and ignore old or CoverFlow requests', () => {
    const r = runtime(); r.state.overlay.hidden = true;
    const native = (by, startTime = 10, extra = '') => r.readNativeSortRequest({ startTime,
        name: 'https://local.test/Items?ParentId=library&SortBy=' + encodeURIComponent(by) + '&SortOrder=Descending' + extra });
    native('AlbumArtist,SortName');
    assert.equal(r.getCurrentSortSettings().by, 'AlbumArtist,SortName');
    native('SortName', 5); assert.equal(r.getCurrentSortSettings().by, 'AlbumArtist,SortName');
    native('SortName', 20, '&Fields=PrimaryImageAspectRatio,People,ChildCount,ParentId,SortName');
    assert.equal(r.getCurrentSortSettings().by, 'AlbumArtist,SortName');
    r.window.location.hash = '#/library?topParentId=another';
    assert.equal(r.getCurrentSortSettings().by, 'SortName');
    r.window.location.hash = '#/library?topParentId=library';
    assert.equal(r.getCurrentSortSettings().order, 'Descending');
});

test('native SDK repeated sort parameters retain every field in priority order', () => {
    const r = runtime(); r.state.overlay.hidden = true;
    r.readNativeSortRequest({ startTime: 20,
        name: 'https://local.test/Items?parentId=library&sortBy=DateCreated&sortBy=SortName&sortOrder=Descending' });
    assert.equal(r.getCurrentSortSettings().by, 'DateCreated,SortName');
    assert.equal(r.getCurrentSortSettings().order, 'Descending');
    r.readNativeSortRequest({ startTime: 30,
        name: 'https://local.test/Items?parentId=library&sortBy=ProductionYear&sortBy=PremiereDate&sortBy=SortName&sortOrder=Ascending' });
    assert.equal(r.getCurrentSortSettings().by, 'ProductionYear,PremiereDate,SortName');
});

test('native stored sorting updates a cached catalog without rewriting native settings', async () => {
    const storage = new Map(); const r = runtime(storage);
    const selected = { Id: 'winnie', Type: 'Movie' }; addEntry(r, selected);
    r.state.api.getItems = async (user, q) => {
        assert.equal(q.SortBy, 'DateCreated,SortName'); assert.equal(q.SortOrder, 'Descending');
        return { Items: [{ Id: 'other' }, selected], TotalRecordCount: 2 };
    };
    const native = JSON.stringify({ SortBy: ['DateCreated', 'SortName'], SortOrder: 'Descending', Filters: { IsPlayed: true } });
    storage.set('Movies - library', native);
    r.onNativeSortStorage({ key: 'Movies - library' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.state.activeSortBy, 'DateCreated,SortName'); assert.equal(r.state.activeSortOrder, 'Descending');
    assert.equal(r.state.entries[r.state.index].Id, 'winnie'); assert.equal(r.state.index, 1);
    assert.equal(storage.get('Movies - library'), native);
    r.readNativeSortRequest({ startTime: 100, name: 'https://local.test/Items?ParentId=library&SortBy=SortName&SortOrder=Ascending' });
    assert.equal(r.getCurrentSortSettings().by, 'DateCreated,SortName');
    assert.equal(r.getCurrentSortSettings().order, 'Descending');
});

test('native sort storage ignores unrelated libraries and malformed preferences', () => {
    const storage = new Map(); const r = runtime(storage); r.state.overlay.hidden = true;
    storage.set('Movies - another-library', JSON.stringify({ SortBy: ['DateCreated', 'SortName'], SortOrder: 'Descending' }));
    r.onNativeSortStorage({ key: 'Movies - another-library' });
    assert.equal(r.getCurrentSortSettings().by, 'SortName');
    for (const value of ['null', '[]', '{bad json', '{"SortBy":["DateCreated"],"SortOrder":"unknown"}']) {
        storage.set('Movies - library', value);
        assert.equal(r.readNativeStoredSort('Movies - library'), null);
        r.onNativeSortStorage({ key: 'Movies - library' });
        assert.equal(r.getCurrentSortSettings().by, 'SortName');
    }
});

test('sorting inside a comic folder keeps the hierarchy and reorders its parent on return', async () => {
    const r = runtime(); r.state.activeCollectionType = 'books';
    r.state.activeSortBy = 'SortName'; r.state.activeSortOrder = 'Ascending';
    const root = [{ Id: 'a', Type: 'Folder' }, { Id: 'b', Type: 'Folder' }];
    r.state.books = root; r.state.entries = root; r.state.index = 1;
    const queries = [];
    r.state.api.getItems = async (user, q) => {
        queries.push(q);
        return { Items: q.ParentId === 'b' ? [{ Id: 'volume', Type: 'Book' }] : root.slice().reverse(), TotalRecordCount: q.ParentId === 'b' ? 1 : 2 };
    };
    r.browseFolder(root[1]); await new Promise(resolve => setImmediate(resolve));
    await r.reloadSortedLibrary({ by: 'SortName', order: 'Descending' });
    assert.equal(r.state.folderId, 'b'); assert.equal(r.state.folderStack.length, 1);
    r.showSeries(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.state.folderId, null); assert.equal(r.state.entries[r.state.index].Id, 'b'); assert.equal(r.state.index, 0);
    assert.equal(queries.at(-1).SortOrder, 'Descending'); assert.equal(queries.at(-1).Recursive, false);
});

test('album artist names accept Jellyfin Name/Id pairs, legacy strings and missing metadata', () => {
    const r = runtime();
    assert.equal(r.getAlbumArtist({ AlbumArtists: [{ Id: 'a', Name: 'Giacomo Puccini' }, { Id: 'b', Name: 'Renata Tebaldi' }] }), 'Giacomo Puccini, Renata Tebaldi');
    assert.equal(r.getAlbumArtist({ AlbumArtists: ['Patti Smith'] }), 'Patti Smith');
    assert.equal(r.getAlbumArtist({ AlbumArtists: { Id: 'a', Name: 'Pyotr Tchaikovsky' } }), 'Pyotr Tchaikovsky');
    assert.equal(r.getAlbumArtist({ AlbumArtists: [], ArtistItems: [{ Id: 'b', Name: 'Orchestra' }], Artists: ['Legacy'] }), 'Orchestra');
    assert.equal(r.getAlbumArtist({ AlbumArtists: [null, {}, ' ', 5], Artists: 'Legacy artist' }), 'Legacy artist');
    assert.equal(r.getAlbumArtist({ AlbumArtists: ['Artist', ' Artist '] }), 'Artist');
    assert.equal(r.getAlbumArtist({}), '');
});

test('artist reordering keeps the album and tolerates structured metadata in the refreshed response', async () => {
    const r = runtime(); addEntry(r, { Id: 'swan', Name: 'Swan Lake', Type: 'MusicAlbum', AlbumArtists: ['Pyotr Tchaikovsky'] });
    r.state.api.getItems = async (user, q) => {
        assert.equal(q.SortBy, 'AlbumArtist,SortName'); assert.equal(q.EnableTotalRecordCount, true);
        return { Items: [{ Id: 'other', Type: 'MusicAlbum', AlbumArtists: [] },
            { Id: 'swan', Name: 'Swan Lake', Type: 'MusicAlbum', AlbumArtists: { Id: 'composer', Name: 'Pyotr Tchaikovsky' } }], TotalRecordCount: 2 };
    };
    await r.reloadSortedLibrary({ by: 'AlbumArtist,SortName', order: 'Ascending' });
    assert.equal(r.state.entries[r.state.index].Id, 'swan');
    assert.equal(r.state.subtitle.textContent, 'Pyotr Tchaikovsky');
    assert.equal(r.state.status.classList.contains('is-error'), false);
});

test('albums have square art and separate front/back controls without nested buttons', async () => {
    const r = runtime();
    const album = { Id: 'album', Type: 'MusicAlbum', Name: 'Album', AlbumArtists: ['Artist'], ProductionYear: 2025 };
    const card = addEntry(r, album);
    assert.equal(card.tagName, 'DIV');
    assert.equal(card.classList.contains('is-album'), true);
    assert.equal(card.querySelector('.ecf-front').tagName, 'BUTTON');
    assert.equal(r.getItemSubtitle(album), 'Artist · 2025');
    r.state.api.getItems = async () => ({ Items: [{ Id: 'song', Name: 'First', IndexNumber: 1,
        ParentIndexNumber: 1, RunTimeTicks: 1850000000 }], TotalRecordCount: 1 });
    await r.flipCurrent(album, card); r.flush();
    assert.equal(card.classList.contains('is-flipped'), true);
    assert.equal(card.querySelector('.ecf-front').inert, true);
    assert.equal(card.querySelector('.ecf-detail-duration').textContent, '3:05');
    assert.equal(card.querySelector('.ecf-back-meta').textContent, 'Artist · 2025 · 1 brano · 3 min');
    assert.equal(card.querySelectorAll('button').every(button => button.querySelectorAll('button').length === 0), true);
});

test('track requests are on demand, ordered by disc and track, cached, and never trigger playback', async () => {
    const r = runtime();
    const entry = { Id: 'album', Type: 'MusicAlbum' };
    const card = addEntry(r, entry);
    let calls = 0;
    r.state.api.getItems = async (user, options) => {
        calls++; assert.equal(user, 'user'); assert.equal(options.ParentId, 'album');
        assert.equal(options.IncludeItemTypes, 'Audio'); assert.equal(options.Limit, 100);
        assert.equal(options.SortBy, 'ParentIndexNumber,IndexNumber,SortName');
        return { Items: [], TotalRecordCount: 0 };
    };
    assert.equal(calls, 0);
    await r.flipCurrent(entry, card); r.flush(); r.closeDetails(true);
    await r.flipCurrent(entry, card); r.flush();
    assert.equal(calls, 1); assert.equal(r.window.location.hash, '#/library?topParentId=library');
});

test('a late response cannot replace the content after closing or switching library', async () => {
    const r = runtime();
    const entry = { Id: 'slow', Type: 'Series' };
    const card = addEntry(r, entry);
    let resolve;
    r.state.api.getItems = () => new Promise(done => { resolve = done; });
    const loading = r.flipCurrent(entry, card);
    r.closeDetails();
    resolve({ Items: [{ Name: 'Old episode' }], TotalRecordCount: 1 });
    await loading; r.flush();
    assert.equal(r.state.detailCard, null); assert.equal(r.state.detailCache.size, 0);
    assert.equal(card.classList.contains('is-flipped'), false);
});

test('TV episodes are grouped by season, including specials, and loaded in pages', async () => {
    const r = runtime(); const entry = { Id: 'show', Type: 'Series' }; const card = addEntry(r, entry);
    const calls = [];
    r.state.api.getItems = async (user, options) => {
        calls.push(options);
        return { Items: [{ Id: String(options.StartIndex), Name: 'Episode', ParentIndexNumber: options.StartIndex ? 1 : 0,
            IndexNumber: 1 }], TotalRecordCount: 2 };
    };
    await r.flipCurrent(entry, card); r.flush();
    assert.equal(calls[0].IncludeItemTypes, 'Episode'); assert.equal(calls[0].IsMissing, false);
    assert.equal(card.querySelector('.ecf-detail-section').textContent, 'Speciali');
    await card.querySelector('.ecf-back-body').querySelector('.ecf-detail-action').events.click();
    assert.equal(calls[1].StartIndex, 1);
    assert.deepEqual(card.querySelectorAll('.ecf-detail-section').map(node => node.textContent), ['Speciali', 'Stagione 1']);
});

test('real folder children stay non-recursive and folders are not inferred from SeriesName', async () => {
    const r = runtime(); r.state.activeCollectionType = 'books';
    let options;
    r.state.api.getItems = async (user, request) => { options = request; return { Items: [], TotalRecordCount: 0 }; };
    await r.loadLibraryPage('user', 'root', 'books', 0, 80);
    assert.equal(options.ParentId, 'root'); assert.equal(options.Recursive, false);
    assert.equal(options.IncludeItemTypes, 'Folder,Book');
    const entries = [{ Id: 'a', Type: 'Folder', Name: 'Same' }, { Id: 'b', Type: 'Folder', Name: 'Same' },
        { Id: 'c', Type: 'Book', SeriesName: 'Other' }];
    r.state.books = entries; r.rebuildEntries();
    assert.equal(r.state.entries, entries); assert.equal(r.state.entries.length, 3);
    assert.equal(r.detailKind(entries[0]), 'folder'); assert.equal(r.detailKind(entries[2]), 'plot');
    const card = addEntry(r, { Id: 'series-folder', Type: 'Folder', Name: 'Series' });
    await r.flipCurrent(r.state.entries[0], card);
    assert.equal(options.ParentId, 'series-folder'); assert.equal(options.Recursive, false);
});

test('returning to a parent folder restores the selected cover and its catalog', async () => {
    const r = runtime(); const root = [{ Id: 'a' }, { Id: 'b' }];
    r.state.books = root; r.state.entries = root; r.state.index = 1;
    r.state.activeCollectionType = 'books';
    r.state.api.getItems = async () => ({ Items: [{ Id: 'volume', Type: 'Book' }], TotalRecordCount: 1 });
    r.browseFolder({ Id: 'sub' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(r.state.folderId, 'sub'); assert.equal(r.state.folderStack.length, 1);
    r.showSeries();
    assert.equal(r.state.folderId, null); assert.equal(r.state.entries, root); assert.equal(r.state.index, 1);
});

test('vertical content scrolling and taps stay native while horizontal swipes change content', async () => {
    const r = runtime(); const entry = { Id: 'album', Type: 'MusicAlbum' }; const card = addEntry(r, entry);
    r.state.api.getItems = async () => ({ Items: [], TotalRecordCount: 0 });
    await r.flipCurrent(entry, card); r.flush();
    const body = card.querySelector('.ecf-back-body');
    r.onWheel({ target: body, deltaY: 40, deltaX: 1, deltaMode: 0, preventDefault() {}, stopPropagation() {} });
    assert.equal(body.scrollTop, 40); assert.equal(r.state.index, 0);
    let captured = 0;
    r.state.stage.setPointerCapture = () => { captured++; };
    r.onPointerDown({ isPrimary: true, pointerId: 9, target: body, clientX: 100, clientY: 100 });
    r.onPointerMove({ pointerId: 9, clientX: 101, clientY: 150 });
    assert.equal(captured, 0);
    r.onPointerUp({ pointerId: 9, clientX: 101 });
    assert.equal(r.state.detailCard, card);
    r.onKeyDown({ key: 'Enter', target: card.querySelector('.ecf-flip-close'), preventDefault() { assert.fail('native button'); } });
    r.onKeyDown({ key: 'Escape', target: body, preventDefault() {} });
    assert.equal(r.state.detailCard, null);
});

function contentAlbums(r) {
    const entries = ['a', 'b', 'c'].map(Id => ({ Id, Name: 'Album ' + Id, Type: 'MusicAlbum' }));
    r.state.books = entries; r.state.entries = entries; r.renderBooks();
    r.state.api.getItems = async (user, q) => ({ Items: [{ Id: q.ParentId + '-song', Name: 'Track ' + q.ParentId, Type: 'Audio' }], TotalRecordCount: 1 });
    return entries;
}

test('navigation keeps content open, preserves it at bounds and ignores stale responses', async () => {
    const r = runtime(); const entries = contentAlbums(r);
    let finishOld;
    r.state.api.getItems = async (user, q) => q.ParentId === 'a'
        ? new Promise(resolve => { finishOld = resolve; })
        : ({ Items: [{ Id: 'b-song', Name: 'Current track', Type: 'Audio' }], TotalRecordCount: 1 });
    const oldRequest = r.flipCurrent(entries[0], r.state.cards[0]);
    r.move(1); await new Promise(resolve => setImmediate(resolve)); r.flush();
    assert.equal(r.state.detailCard, r.state.cards[1]);
    assert.equal(r.state.detailKey, 'item:b');
    assert.equal(r.state.cards[1].querySelector('.ecf-detail-name').textContent, 'Current track');
    finishOld({ Items: [{ Id: 'old', Name: 'Stale track' }], TotalRecordCount: 1 }); await oldRequest;
    assert.equal(r.state.cards[1].querySelector('.ecf-detail-name').textContent, 'Current track');
    r.move(1); await new Promise(resolve => setImmediate(resolve));
    const body = r.state.cards[2].querySelector('.ecf-back-body'); body.scrollTop = 73;
    r.move(1);
    assert.equal(r.state.index, 2); assert.equal(body.scrollTop, 73);
    assert.equal(r.state.detailCard, r.state.cards[2]);
});

test('horizontal wheel and side-cover clicks navigate content while vertical reading stays in its list', async () => {
    const r = runtime(); const entries = contentAlbums(r);
    await r.flipCurrent(entries[0], r.state.cards[0]); r.flush();
    const body = r.state.detailCard.querySelector('.ecf-back-body');
    const wheel = { target: body, deltaX: 80, deltaY: 2, deltaMode: 0, preventDefault() {}, stopPropagation() {} };
    r.onWheel(wheel); await new Promise(resolve => setImmediate(resolve)); r.flush();
    assert.equal(r.state.index, 1); assert.equal(r.state.detailCard, r.state.cards[1]);
    r.state.cards[2].querySelector('.ecf-front').events.click();
    await new Promise(resolve => setImmediate(resolve)); r.flush();
    assert.equal(r.state.index, 2); assert.equal(r.state.detailCard, r.state.cards[2]);
    r.onWheel({ ...wheel, target: r.state.detailCard.querySelector('.ecf-back-body'), deltaX: 0, deltaY: 90 });
    assert.equal(r.state.index, 2);
    assert.equal(r.state.detailCard.querySelector('.ecf-back-body').scrollTop, 90);
    r.state.wheelLockedUntil = 0;
    r.onWheel({ ...wheel, target: r.state.stage, deltaX: 0, deltaY: -80 });
    assert.equal(r.state.index, 1); assert.equal(r.state.detailCard, r.state.cards[1]);
});

test('swiping a content row changes album and suppresses accidental track activation', async () => {
    const r = runtime(); const entries = contentAlbums(r);
    await r.flipCurrent(entries[0], r.state.cards[0]); r.flush();
    let captured = 0; r.state.stage.setPointerCapture = () => { captured++; };
    const row = r.state.detailCard.querySelector('.ecf-detail-row');
    const oldBack = r.state.detailCard.querySelector('.ecf-back');
    r.onPointerDown({ isPrimary: true, pointerId: 8, clientX: 200, clientY: 200, target: row });
    r.onPointerMove({ pointerId: 8, clientX: 140, clientY: 203, preventDefault() {} });
    assert.equal(captured, 1);
    r.onPointerUp({ pointerId: 8, clientX: 140 });
    assert.equal(r.state.index, 1); assert.equal(r.state.detailCard, r.state.cards[1]);
    let cancelled = false;
    oldBack.events.click({ preventDefault() { cancelled = true; }, stopPropagation() {} });
    assert.equal(cancelled, true);
});

test('left/right keys navigate from a content row without taking its Enter or vertical keys', async () => {
    const r = runtime(); const entries = contentAlbums(r);
    await r.flipCurrent(entries[0], r.state.cards[0]); r.flush();
    const row = r.state.detailCard.querySelector('.ecf-detail-row');
    for (const key of ['Enter', 'ArrowDown']) {
        r.onKeyDown({ target: row, key, preventDefault() { assert.fail('native reading/activation'); } });
    }
    r.onKeyDown({ target: row, key: 'ArrowRight', preventDefault() {} });
    assert.equal(r.state.index, 1); assert.equal(r.state.detailCard, r.state.cards[1]);
});

test('accelerated content navigation fetches the settled item rather than every transient album', async () => {
    const r = runtime(); const entries = contentAlbums(r); const requests = [];
    r.state.api.getItems = async (user, q) => {
        requests.push(q.ParentId); return { Items: [], TotalRecordCount: 0 };
    };
    await r.flipCurrent(entries[0], r.state.cards[0]); r.flush();
    r.state.stage.classList.add('is-fast-scrolling');
    r.move(1); r.move(1);
    assert.deepEqual(requests, ['a']);
    r.flush(); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, ['a', 'c']);
    assert.equal(r.state.detailCard, r.state.cards[2]);
});

test('books fetch their plot only when opened and render metadata as plain text', async () => {
    const r = runtime(); const entry = { Id: 'book', Type: 'Book' }; const card = addEntry(r, entry);
    let requests = 0;
    r.state.api.getItem = async (user, id) => {
        requests++; assert.equal(user, 'user'); assert.equal(id, 'book');
        return { Overview: '<p>Plot</p><script>unsafe()</script>', Type: 'Book', People: [{ Type: 'Author', Name: 'Author' }] };
    };
    assert.equal(requests, 0); await r.flipCurrent(entry, card);
    assert.equal(requests, 1); assert.equal(card.querySelector('.ecf-plot').textContent, 'Safe plot text');
    assert.equal(card.querySelector('.ecf-back-meta').textContent, 'Author');
});

test('failed content requests offer a retry and the metadata cache is bounded', async () => {
    const r = runtime(); const entry = { Id: 'album', Type: 'MusicAlbum' }; const card = addEntry(r, entry);
    r.state.api.getItems = async () => { throw Error('offline'); };
    await r.flipCurrent(entry, card);
    assert.equal(card.querySelector('.ecf-back-body').querySelector('.ecf-detail-action').textContent, 'Riprova');
    for (let i = 0; i < 20; i++) r.rememberDetails(String(i), {});
    assert.equal(r.state.detailCache.size, 8); assert.equal(r.state.detailCache.has('0'), false);
});
