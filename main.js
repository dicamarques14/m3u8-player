function parseCMPonyUrl(url) {
    const clipMPonyRegex = /^https:\/\/www\.clipmyhorse\.tv\/(?:[a-z]{2}_[A-Z]{2}\/)?(ondemand|horse|live|events)\/(.+)/;

    // Check if it's a valid CMPony URL
    const isValidCMPonyUrl = clipMPonyRegex.test(url);
    if (!isValidCMPonyUrl) {
        console.warn("parseCMPonyUrl", 'Invalid URL for CMPony');
        return null;
    }

    // Type A: slug segments may follow competition id before ?query (e.g. .../443288/csn-b-...?start_at=)
    // Series pages link the same videos as /events/<eventId>/episodes/<competitionId>.
    const typeAPathRegex = /\/events?\/(\d+)\/(?:competition|episodes)\/(\d+)(?:\/[^?#]*)?/;

    // Type B URL regex
    const typeBRegex = /\/horse\/([a-z0-9\-]+)#(\d+)/;

    // Type C URL regex (live event)
    const typeCRegex = /\/live\/(\d+)(?:\/.+)?/;

    // Type D: event overview page, links out to one or more live arenas (e.g. /events/19807/slug)
    const typeDRegex = /\/events\/(\d+)(?:\/[^?#]*)?/;

    let result = {};

    if (typeAPathRegex.test(url)) {
        const [, eventId, event_channel_id] = url.match(typeAPathRegex);
        result = {
            type: 'A',
            eventId,
            event_channel_id
        };
        try {
            const u = new URL(url);
            const startAtParam = u.searchParams.get('start_at');
            if (startAtParam != null && String(startAtParam).trim() !== '') {
                result.startAtId = String(startAtParam).trim();
            }
            const frag = u.hash.length > 1 ? u.hash.slice(1) : '';
            if (frag && /^\d+$/.test(frag)) {
                result.subpartId = frag;
            }
        } catch (e) {
            /* ignore malformed URL */
        }
    } else if (typeBRegex.test(url)) {
        // Extract horse and videoNum for Type B URL
        const [, horse, videoNum] = url.match(typeBRegex);
        result = {
            type: 'B',
            horse,
            videoNum
        };
    } else if (typeCRegex.test(url)) {
        // Extract eventId for Type C URL
        const [, event_channel_id] = url.match(typeCRegex);
        result = {
            type: 'C',
            event_channel_id
        };
    } else if (typeDRegex.test(url)) {
        // Extract eventId for Type D URL (overview page, resolved to a live arena later)
        const [, eventId] = url.match(typeDRegex);
        result = {
            type: 'D',
            eventId
        };
    } else {
        console.warn("parseCMPonyUrl", 'URL does not match any recognized format');
        return null;
    }

    return result;
}

// Bumped whenever a load starts, ends or is cancelled. Work that began under an older number
// must not touch the screen any more: tapping a second competition while the first is still
// loading would otherwise let the slower one win.
var loadRun = 0;

// Settles like `promise`, or never when that load has been superseded meanwhile, which stops
// the function awaiting it.
function whileCurrent(promise) {
    var run = loadRun;
    return promise.then(function (value) {
        return run === loadRun ? value : new Promise(function () { /* superseded */ });
    });
}

async function doFetchWithCors(url, silent) {
    const data = await whileCurrent(fetchJsonWithCors(url));
    if (!data && !silent) {
        displayError('Could not load playlist metadata. Check your connection or try again.');
    }
    return data;
}

async function fetchJsonWithCors(url) {
    try {
        return await fetch(`https://allorigins.thedg.xyz/get?url=${encodeURIComponent(url)}`)
            .then(response => {
                if (response.ok) return response.json()
                throw new Error('Network response was not ok.')
            })
            .then(data => {
                return JSON.parse(data.contents);
            }
            );
    } catch (error) {
        console.error("doFetchWithCors", error);
    }
}

// Fetches a page's raw HTML through the CORS proxy without assuming it's JSON (unlike doFetchWithCors).
async function doFetchRawWithCors(url, silent) {
    const html = await whileCurrent(fetchRawWithCors(url));
    if (html === null && !silent) {
        displayError('Could not load the event page. Check your connection or try again.');
    }
    return html;
}

async function fetchRawWithCors(url) {
    try {
        const response = await fetch(`https://allorigins.thedg.xyz/get?url=${encodeURIComponent(url)}`);
        if (!response.ok) {
            throw new Error('Network response was not ok.');
        }
        const data = await response.json();
        return data.contents;
    } catch (error) {
        console.error("doFetchRawWithCors", error);
        return null;
    }
}

function looksLikeM3u8(url) {
    try {
        return /\.m3u8$/i.test(new URL(url, window.location.href).pathname);
    } catch (e) {
        return /\.m3u8(\?|#|$)/i.test(String(url));
    }
}

function playerdataUrlForParsed(parsedUrl) {
    switch (parsedUrl.type) {
        case 'A':
            return `https://www.clipmyhorse.tv/en_US/archive/playerdata/${parsedUrl.eventId}/${parsedUrl.event_channel_id}`;
        case 'B':
            return `https://www.clipmyhorse.tv/en_US/playlist/playerdata/${parsedUrl.horse}`;
        case 'C':
            //<any_valid_event_ID>/event_channel_id
            return `https://www.clipmyhorse.tv/en_US/live/playerdata/14178/${parsedUrl.event_channel_id}`;
        default:
            return null;
    }
}

// The one player page (movi-player, see player/src/player.ts).
var PLAYER_PATH = './player/';

// atEpoch: for a live stream, the wall-clock time (Unix seconds) to start the DVR at; the
// player rebuilds the playlist from there to now (player/src/dvr.ts).
function navigateToPlayer(playlistUrl, startSeconds, originalUrl, atEpoch) {
    if (!looksLikeM3u8(playlistUrl)) {
        displayError('Resolved stream does not look like an m3u8 playlist: ' + (playlistUrl || '(empty)'));
        return;
    }
    var encoded = encodeURIComponent(playlistUrl);
    var params = new URLSearchParams();
    if (typeof startSeconds === 'number' && Number.isFinite(startSeconds) && startSeconds >= 0) {
        params.set('t', String(startSeconds));
    }
    if (typeof atEpoch === 'number' && Number.isFinite(atEpoch) && atEpoch > 0) {
        params.set('at', String(Math.floor(atEpoch)));
    }
    if (originalUrl) {
        params.set('orig', originalUrl);
    }
    var query = params.toString();
    var href = PLAYER_PATH + (query ? '?' + query : '') + '#' + encoded;
    window.location.href = href;
}

async function fetchPlayerData(url) {
    let parsedUrl = parseCMPonyUrl(url);

    if (!parsedUrl) {
        if (looksLikeM3u8(url)) {
            window.location.href = PLAYER_PATH + '#' + encodeURIComponent(url);
        } else {
            displayError('Could not parse this URL as a clipmyhorse.tv link, and it does not look like a direct .m3u8 URL: ' + url);
        }
        return;
    }

    let playerdataUrl = '';

    if (parsedUrl.type === 'C' || parsedUrl.type === 'D') {
        // Both a live page (/live/<id>/slug) and an event overview page (/events/<id>/slug) embed
        // a <cmh-video-player-live data-path="playerdata/<eventId>/<event_channel_id>?..."> tag.
        // Scraping it is more accurate than guessing from the URL (handles multi-arena overview
        // pages correctly), so try it for both types; only the trailing id pair matters.
        const html = await doFetchRawWithCors(url, true);
        const dataPathMatch = html && html.match(/<cmh-video-player-live[^>]*\bdata-path="([^"]+)"/);
        const idsMatch = dataPathMatch && dataPathMatch[1].match(/playerdata\/(\d+)\/(\d+)/);

        if (idsMatch) {
            const [, eventId, event_channel_id] = idsMatch;
            parsedUrl = { type: 'C', eventId, event_channel_id };
        } else if (parsedUrl.type === 'C') {
            // Fallback: confirmed the server ignores the first id entirely, so a /live/ URL can
            // skip scraping and go straight from its own event_channel_id.
            parsedUrl = { type: 'C', eventId: '14178', event_channel_id: parsedUrl.event_channel_id };
        } else {
            displayError('Could not find a live player on this event page (eventId ' + parsedUrl.eventId + ').');
            return;
        }
    }

    playerdataUrl = playerdataUrlForParsed(parsedUrl);
    if (!playerdataUrl) {
        displayError('Unknown URL type');
        return;
    }

    // Fetch and handle the player data
    try {
        const response = await doFetchWithCors(playerdataUrl);
        if (!response) {
            return;
        }
        await handlePlayerRedirect(parsedUrl, response, url);
    } catch (error) {
        console.error('fetchPlayerData error:', error.message);
        displayError('Failed to fetch player data.');
    }
}

// Helper to handle redirection based on parsed URL type
function pickStreamFromStreams(streams, subpartId) {
    if (!Array.isArray(streams) || streams.length === 0) {
        return null;
    }
    if (subpartId == null || subpartId === '') {
        return streams[0];
    }
    return streams.find(function (s) {
        return s && String(s.subpart_id) === String(subpartId);
    }) || null;
}

function videoDataUrlForSubpart(subpartId) {
    return 'https://d3j92f3aek4h9x.cloudfront.net/en/us/videodata/' + encodeURIComponent(String(subpartId).trim());
}

function secondFromVideoDataEntries(entries, startAtId) {
    var cue = entries.find(function (e) {
        return e && String(e.id) === String(startAtId);
    });
    if (!cue) {
        return null;
    }
    var sec = typeof cue.second === 'number' ? cue.second : parseFloat(String(cue.second));
    return Number.isFinite(sec) && sec >= 0 ? sec : null;
}

async function fetchVideoDataEntriesForSubpart(subpartId, silentFetch) {
    var videoData = await doFetchWithCors(videoDataUrlForSubpart(subpartId), silentFetch);
    if (!videoData) {
        return null;
    }
    var entries = Array.isArray(videoData) ? videoData : (videoData && videoData.data);
    if (!Array.isArray(entries)) {
        if (!silentFetch) {
            displayError('Video timeline data was not in the expected format.');
        }
        return null;
    }
    return entries;
}

async function resolveStartSecondsForTypeA(streamA, startAtId) {
    if (startAtId == null || startAtId === '') {
        return undefined;
    }
    var subpartId = streamA && streamA.subpart_id;
    if (subpartId == null || String(subpartId).trim() === '') {
        displayError('Cannot resolve start time: stream has no subpart_id.');
        return null;
    }
    var entries = await fetchVideoDataEntriesForSubpart(String(subpartId).trim(), false);
    if (!entries) {
        return null;
    }
    var sec = secondFromVideoDataEntries(entries, startAtId);
    if (sec === null) {
        displayError('Could not find a timeline entry for start_at id ' + startAtId + '.');
        return null;
    }
    return sec;
}

async function findStreamByStartAtAcrossStreams(streams, startAtId) {
    var tried = new Set();
    for (var i = 0; i < streams.length; i++) {
        var s = streams[i];
        if (!s || !s.playlistfile) {
            continue;
        }
        if (s.subpart_id == null || String(s.subpart_id).trim() === '') {
            continue;
        }
        var sid = String(s.subpart_id).trim();
        if (tried.has(sid)) {
            continue;
        }
        tried.add(sid);
        var entries = await fetchVideoDataEntriesForSubpart(sid, true);
        if (!entries) {
            continue;
        }
        var sec = secondFromVideoDataEntries(entries, startAtId);
        if (sec !== null) {
            return { stream: s, startSeconds: sec };
        }
    }
    displayError('Could not find which part matches this start_at id.');
    return null;
}

async function handlePlayerRedirect(parsedUrl, response, originalUrl) {
    if (parsedUrl.type === 'A') {
        var streamsA = response && response.streams;
        if (!Array.isArray(streamsA) || streamsA.length === 0) {
            displayError('Player data did not include a stream.');
            return;
        }

        var hasSubpart = parsedUrl.subpartId != null && parsedUrl.subpartId !== '';
        var hasStartAt = parsedUrl.startAtId != null && parsedUrl.startAtId !== '';

        var streamA;
        var startSecondsA;

        if (hasSubpart) {
            streamA = pickStreamFromStreams(streamsA, parsedUrl.subpartId);
            if (!streamA || !streamA.playlistfile) {
                displayError('No stream matched the requested part (#' + parsedUrl.subpartId + ').');
                return;
            }
            if (hasStartAt) {
                var resolvedKnown = await resolveStartSecondsForTypeA(streamA, parsedUrl.startAtId);
                if (resolvedKnown === null) {
                    return;
                }
                startSecondsA = resolvedKnown;
            }
        } else if (hasStartAt) {
            var found = await findStreamByStartAtAcrossStreams(streamsA, parsedUrl.startAtId);
            if (!found) {
                return;
            }
            streamA = found.stream;
            startSecondsA = found.startSeconds;
        } else {
            streamA = streamsA[0];
            if (!streamA || !streamA.playlistfile) {
                displayError('Player data did not include a stream.');
                return;
            }
        }

        navigateToPlayer(streamA.playlistfile, startSecondsA, originalUrl);
    } else if (parsedUrl.type === 'C') {
        var streamsC = response && response.streams;
        if (!Array.isArray(streamsC) || streamsC.length === 0 || !streamsC[0] || !streamsC[0].playlistfile) {
            displayError('Player data did not include a stream.');
            return;
        }
        navigateToPlayer(streamsC[0].playlistfile, undefined, originalUrl);
    } else if (parsedUrl.type === 'B') {
        try {
            if (!response || response.playlist == null) {
                displayError('Player data did not include a playlist.');
                return;
            }
            var playlist = typeof response.playlist === 'string' ? JSON.parse(response.playlist) : response.playlist;
            var entry = playlist && playlist[parsedUrl.videoNum];
            var streamUrl = entry && entry.stream_url;
            if (!streamUrl) {
                displayError('That horse video index was not found in the playlist.');
                return;
            }
            navigateToPlayer(streamUrl, undefined, originalUrl);
        } catch (error) {
            console.error('handlePlayerRedirect error:', error.message);
            displayError('Failed to parse response data.');
        }
    }
}

// ---------------------------------------------------------------------------
// Picker: browse an event's competitions, and a competition's horse/rider list,
// so a stream can be opened at the exact second a given competitor starts.
// ---------------------------------------------------------------------------

var formatClock = CMP.formatClock;

// ---- loading and cancelling ----------------------------------------------------------------

function pickerIsOpen() {
    return $('#picker-modal').hasClass('show');
}

// From the picker, the tapped row stays lit while the list waits; from the home card, the Play
// button shows it.
function beginLoading($row) {
    loadRun++;
    hideErrors();
    if (pickerIsOpen()) {
        $('#picker-modal').addClass('is-busy');
        $('#picker-list').attr('aria-busy', 'true').find('.is-picked').removeClass('is-picked');
        if ($row) {
            $row.addClass('is-picked').find('.picker-hit')
                .append('<span class="spinner" role="status" aria-label="Loading"></span>');
        }
    } else {
        $('#play-btn').prop('disabled', true).html('<span class="spinner" aria-hidden="true"></span> Loading…');
    }
}

function endLoading() {
    loadRun++;
    $('#play-btn').prop('disabled', false).text('▶\uFE0E Play');
    $('#picker-modal').removeClass('is-busy');
    $('#picker-list').removeAttr('aria-busy').find('.picker-hit .spinner').remove();
}

function hideErrors() {
    $('#alert-box, #picker-error').prop('hidden', true);
}

// ---- rows ----------------------------------------------------------------------------------

// One tappable row: { main, sub, right, number (start number plate), icon, kind }.
// row.detail: function returning the content of an inline details block, toggled by an ℹ
// button on the row (built on first open). onRemove adds a ✕ button.
function buildRow(row, onTap, onRemove) {
    var $row = $('<div class="picker-row">');
    var hero = row.kind === 'live' || row.kind === 'start';
    $row.attr({ 'data-day': row.day || null, 'data-height': row.height || null });
    $row.toggleClass('row-hero', hero).toggleClass('row-link', row.kind === 'history');
    $row.attr('data-search', [row.number ? '#' + row.number : '', row.main, row.sub, row.url]
        .filter(Boolean).join(' ').toLowerCase());

    // The buttons are siblings, not nested: a button inside a button is invalid HTML.
    var $hit = $('<button type="button" class="picker-hit">');
    if (row.kind === 'live') {
        $hit.append('<span class="live-dot" aria-hidden="true"></span>');
    } else if (row.kind === 'start') {
        $hit.append('<span class="play-mark" aria-hidden="true">▶&#xFE0E;</span>');
    } else if (row.number) {
        $hit.append($('<span class="plate">').text(row.number));
    } else if (row.icon) {
        $hit.append($('<span class="row-icon" aria-hidden="true">').text(row.icon));
    }
    var $text = $('<span class="row-text">').append($('<span class="row-main">').text(row.main));
    if (row.sub) {
        var $sub = $('<span class="row-sub">').text(row.sub);
        if (row.flag) {
            $sub.prepend($('<img class="flag" alt="" loading="lazy">').attr('src', row.flag));
        }
        $text.append($sub);
    }
    $hit.append($text);
    if (row.right) {
        $hit.append($('<span class="row-right">').text(row.right));
    }
    $hit.on('click', function () { onTap(row, $row); });
    $row.append($hit);

    if (typeof row.detail === 'function') {
        var $detail = null;
        $row.append($('<button type="button" class="icon-btn picker-info" aria-expanded="false">')
            .attr('aria-label', 'Details of ' + row.main)
            .append('<span aria-hidden="true">i</span>')
            .on('click', function () {
                if (!$detail) {
                    $detail = $('<div class="picker-detail">').append(row.detail()).appendTo($row);
                } else {
                    $detail.prop('hidden', !$detail.prop('hidden'));
                }
                var open = !$detail.prop('hidden');
                this.setAttribute('aria-expanded', String(open));
                if (open) {
                    // Opened near the bottom of the screen: bring it into view.
                    $detail[0].scrollIntoView({ block: 'nearest' });
                }
            }));
    }
    if (onRemove) {
        $row.append($('<button type="button" class="icon-btn picker-remove">')
            .attr('aria-label', 'Remove ' + row.main)
            .append('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>')
            .on('click', function () { onRemove(row, $row); }));
    }
    return $row;
}

function buildEmpty(icon, title, text) {
    return $('<div class="picker-empty">')
        .append($('<span class="big" aria-hidden="true">').text(icon))
        .append($('<b>').text(title))
        .append($('<span>').text(text));
}

// ---- the picker ----------------------------------------------------------------------------
// Lists opened from other lists stack up (history > competitions > riders). Each one is also a
// browser history entry, so the phone's Back button or swipe returns to the previous list and
// then closes the picker, instead of leaving the site.

var pickerViews = [];
// Below this the whole list is on screen anyway.
var FILTER_MIN_ROWS = 8;

function pickerLevel() {
    return (window.history.state && window.history.state.picker) || 0;
}

// Values for one chip group, in order; empty when there is nothing to choose between.
function chipValues(rows, key, orderKey) {
    var order = {};
    rows.forEach(function (r) {
        if (r[key] && !(r[key] in order)) {
            order[r[key]] = orderKey ? r[orderKey] : parseFloat(r[key]);
        }
    });
    var values = Object.keys(order).sort(function (a, b) { return order[a] - order[b]; });
    return values.length > 1 ? values : [];
}

// One row of toggle chips per group; tapping the active chip clears it.
function renderChips(view) {
    var $chips = $('#picker-chips').empty();
    ['day', 'height'].forEach(function (key) {
        if (!view.chips[key].length) {
            return;
        }
        var $group = $('<div class="chip-row" role="group">').attr('aria-label', 'Filter by ' + key);
        view.chips[key].forEach(function (value) {
            $('<button type="button" class="chip">')
                .text(value)
                .attr('aria-pressed', String(view.picked[key] === value))
                .on('click', function () {
                    view.picked[key] = view.picked[key] === value ? '' : value;
                    $group.children().attr('aria-pressed', 'false');
                    this.setAttribute('aria-pressed', String(view.picked[key] === value));
                    applyFilter();
                    $('#picker-list').scrollTop(0);
                })
                .appendTo($group);
        });
        $chips.append($group);
    });
}

// opts.unit: what the rows are, for the count ("rider" -> "43 riders").
// opts.onRemove: adds a ✕ on every row that removes it in place (used by the history picker).
// opts.empty: element shown when there are no rows (left).
function showPicker(title, rows, onPick, opts) {
    opts = opts || {};
    endLoading();
    hideErrors();

    var $body = $('<div>');
    var $links = $('<div class="picker-links">');
    var $rows = $('<div>');
    function pick(row, $row) {
        beginLoading($row);
        onPick(row);
    }
    var remove = opts.onRemove && function (row, $row) {
        $row.remove();
        opts.onRemove(row);
        applyFilter();
    };
    rows.forEach(function (row) {
        if (row.kind === 'link') {
            $links.append($('<a target="_blank" rel="noopener">')
                .attr({ href: row.url, 'data-search': (row.main + ' ' + row.url).toLowerCase() })
                .text(row.main));
        } else if (row.kind === 'live' || row.kind === 'start') {
            $body.append(buildRow(row, pick));
        } else {
            $rows.append(buildRow(row, pick, remove));
        }
    });
    if (/^https?:\/\//i.test(opts.poster || '')) {
        $body.prepend($('<img class="poster" alt="">').attr('src', opts.poster)
            .on('error', function () { $(this).remove(); }));
    }
    if ($links.children().length) {
        $body.append($links);
    }
    $body.append($rows);

    if (!pickerIsOpen()) {
        pickerViews = [];
    } else if (pickerViews.length) {
        pickerViews[pickerViews.length - 1].scroll = $('#picker-list').scrollTop();
    }
    var chips = { day: chipValues(rows, 'day', 'dayOrder'), height: chipValues(rows, 'height') };
    pickerViews.push({
        chips: chips,
        picked: { day: '', height: '' },
        title: title,
        $body: $body,
        $rows: $rows,
        unit: opts.unit || 'item',
        empty: opts.empty,
        filterable: rows.length >= FILTER_MIN_ROWS || chips.day.length > 0 || chips.height.length > 0,
        timed: rows.some(function (r) { return r.timestamp; }),
        query: '',
        scroll: 0
    });
    window.history.pushState({ picker: pickerViews.length }, '');
    $('#picker-modal').modal('show');
    renderPicker();
}

function renderPicker() {
    var view = pickerViews[pickerViews.length - 1];
    $('#picker-title').text(view.title);
    $('#picker-back').prop('hidden', pickerViews.length < 2);
    $('#picker-tools').prop('hidden', !view.filterable);
    $('#picker-latest').prop('hidden', !view.timed);
    $('#picker-filter').val(view.query);
    renderChips(view);
    // detach, not empty: a list underneath must keep its handlers for when it comes back.
    $('#picker-list').children().detach();
    $('#picker-list').append(view.$body);
    applyFilter();
    $('#picker-list').scrollTop(view.scroll);
}

function applyFilter() {
    var view = pickerViews[pickerViews.length - 1];
    if (!view) {
        return;
    }
    var q = view.query.toLowerCase().trim();
    view.$body.find('[data-search]').each(function () {
        this.hidden = !!q && this.getAttribute('data-search').indexOf(q) === -1;
    });

    var picked = view.picked;
    view.$rows.children().each(function () {
        if ((picked.day && this.getAttribute('data-day') !== picked.day) ||
            (picked.height && this.getAttribute('data-height') !== picked.height)) {
            this.hidden = true;
        }
    });
    var filtered = !!(q || picked.day || picked.height);

    var total = view.$rows.children().length;
    var shown = view.$rows.children().not('[hidden]').length;
    $('#picker-count').text((filtered ? shown + ' of ' : '') + total + ' ' + view.unit + (total === 1 ? '' : 's'));

    view.$body.children('.picker-empty').remove();
    if (!total && view.empty) {
        view.$body.append(view.empty);
    } else if (filtered && !shown) {
        view.$body.append(buildEmpty('🏴‍☠️', 'No ' + view.unit + ' found',
            q ? 'Nothing here matches “' + view.query.trim() + '”.' : 'Nothing matches these filters.'));
    }
}

function wirePicker() {
    var list = document.getElementById('picker-list');
    var filter = document.getElementById('picker-filter');

    filter.addEventListener('input', function () {
        pickerViews[pickerViews.length - 1].query = filter.value;
        applyFilter();
        list.scrollTop = 0;
    });
    filter.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
            filter.blur();
        }
    });
    $('#picker-filter-clear').on('click', function () {
        filter.value = '';
        filter.dispatchEvent(new Event('input'));
        filter.focus();
    });
    // Scrolling the results puts the keyboard away.
    list.addEventListener('touchmove', function () { filter.blur(); }, { passive: true });

    $('#picker-latest').on('click', function () { list.scrollTop = list.scrollHeight; });
    $('#picker-back').on('click', function () { window.history.back(); });
    $('#picker-error-close').on('click', hideErrors);

    window.addEventListener('popstate', function () {
        if (!pickerIsOpen()) {
            return;
        }
        endLoading();
        hideErrors();
        var level = pickerLevel();
        if (!level) {
            $('#picker-modal').modal('hide');
        } else if (level < pickerViews.length) {
            pickerViews.length = level;
            renderPicker();
        }
    });
    // Closed with ✕, Escape or a tap outside: drop the lists' browser history entries too.
    $('#picker-modal').on('hidden.bs.modal', function () {
        endLoading();
        if (pickerLevel()) {
            window.history.go(-pickerLevel());
        }
    });

    // The on-screen keyboard covers fixed elements instead of resizing them, so while it is open
    // the picker is fitted to the part of the screen that is left (see --vv-* in index.html).
    var vv = window.visualViewport;
    if (vv) {
        var fit = function () {
            var root = document.documentElement.style;
            if (vv.scale < 1.05 && window.innerHeight - vv.height > 120) {
                root.setProperty('--vv-height', vv.height + 'px');
                root.setProperty('--vv-top', vv.offsetTop + 'px');
            } else {
                root.removeProperty('--vv-height');
                root.removeProperty('--vv-top');
            }
        };
        vv.addEventListener('resize', fit);
        vv.addEventListener('scroll', fit);
    }
}

// ---------------------------------------------------------------------------
// URL history: every played link is kept locally so old events can be reopened
// without digging the link out of clipmyhorse again.
// ---------------------------------------------------------------------------

var HISTORY_KEY = 'm3u8-history';
var HISTORY_MAX = 30;

function loadHistory() {
    try {
        var raw = JSON.parse(localStorage.getItem(HISTORY_KEY));
        return Array.isArray(raw) ? raw.filter(function (e) { return e && e.url; }) : [];
    } catch (e) {
        return [];
    }
}

function saveHistory(entries) {
    try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, HISTORY_MAX)));
    } catch (e) {
        console.warn('saveHistory', e);
    }
}

// Most recent first, one entry per URL: replaying an old link floats it back to the top.
function rememberUrl(url) {
    url = String(url || '').trim();
    if (!url) {
        return;
    }
    var all = loadHistory();
    var known = all.find(function (e) { return e.url === url; });
    var entries = all.filter(function (e) { return e.url !== url; });
    entries.unshift({ url: url, ts: Date.now(), title: known && known.title });
    saveHistory(entries);
}

// Once a competition's real name is known, the history shows that instead of its id.
function nameUrl(url, title) {
    var entries = loadHistory();
    var entry = entries.find(function (e) { return e.url === url; });
    if (entry && title) {
        entry.title = String(title);
        saveHistory(entries);
        renderRecent();
    }
}

function forgetUrl(url) {
    saveHistory(loadHistory().filter(function (e) { return e.url !== url; }));
}

var HISTORY_KIND = {
    A: { name: 'Competition', icon: '🏆' },
    B: { name: 'Horse', icon: '🐴' },
    C: { name: 'Live', icon: '🔴' },
    D: { name: 'Event', icon: '🏟️' }
};

// The row for a history entry: its remembered title, else the words in the link
// (".../events/19807/csi-3-vilamoura" -> "csi 3 vilamoura"), else its kind and id.
function historyRow(entry) {
    var url = entry.url;
    var parsed = parseCMPonyUrl(url);
    var kind = parsed ? HISTORY_KIND[parsed.type] : { name: 'Direct stream', icon: '🎞️' };
    var words = '';
    try {
        // A horse link holds only a random id, no words.
        var segments = parsed && parsed.type === 'B' ? [] : new URL(url).pathname.split('/').filter(Boolean);
        for (var i = segments.length - 1; i >= 0; i--) {
            // The last id ends the search: what comes before it ("competition", "ondemand") is
            // the site's own path, not a name.
            if (parsed && /^\d+$/.test(segments[i])) {
                break;
            }
            if (/[a-z]/i.test(segments[i]) && segments[i].indexOf('.') === -1) {
                words = decodeURIComponent(segments[i]).replace(/[-_]+/g, ' ');
                break;
            }
        }
    } catch (e) {
        /* not a parseable URL; fall through */
    }
    var id = parsed && (parsed.videoNum || parsed.event_channel_id || parsed.eventId);
    return {
        kind: 'history',
        icon: kind.icon,
        main: entry.title || words || (id ? kind.name + ' ' + id : url),
        sub: kind.name + ' · ' + timeAgo(entry.ts),
        url: url
    };
}

function timeAgo(ts) {
    var mins = Math.floor((Date.now() - (ts || 0)) / 60000);
    if (!Number.isFinite(mins) || mins < 1) {
        return 'just now';
    }
    if (mins < 60) {
        return mins + 'm ago';
    }
    var hours = Math.floor(mins / 60);
    if (hours < 24) {
        return hours + 'h ago';
    }
    var days = Math.floor(hours / 24);
    return days < 30 ? days + 'd ago' : new Date(ts).toLocaleDateString();
}

// Puts the link in the box and at the top of the history.
function useLink(url) {
    document.getElementById('m3u8-placeholder').value = url;
    localStorage.setItem('m3u8-link', url);
    rememberUrl(url);
    renderRecent();
}

// Opens a link from the home card.
function openLink(url) {
    url = url.trim();
    useLink(url);
    beginLoading();
    browseAndPlay(url);
}

function showHistoryPicker() {
    showPicker('History', loadHistory().map(historyRow), function (row) {
        useLink(row.url);
        browseAndPlay(row.url);
    }, {
        unit: 'link',
        empty: buildEmpty('🏴‍☠️', 'No treasure yet', 'Links you play are kept here.'),
        onRemove: function (row) {
            forgetUrl(row.url);
            renderRecent();
        }
    });
}

// The last few links on the home card, one tap away.
var RECENT_ROWS = 3;

function renderRecent() {
    var rows = loadHistory().slice(0, RECENT_ROWS).map(historyRow);
    $('#recent').prop('hidden', !rows.length);
    $('#recent-list').empty().append(rows.map(function (row) {
        return buildRow(row, function () { openLink(row.url); });
    }));
}

// Each subpart is a separate video with its own m3u8 and its own videodata list, so a
// competitor row has to carry the playlist it belongs to alongside its offset.
async function buildCompetitorRows(response) {
    var subparts = Array.isArray(response && response.subparts) ? response.subparts.slice() : [];
    var streams = (response && response.streams) || [];
    if (!subparts.length) {
        return [];
    }
    subparts.sort(function (a, b) {
        return (a.subpart_display_order || 0) - (b.subpart_display_order || 0);
    });

    var multipart = subparts.length > 1;
    var lists = await Promise.all(subparts.map(function (sp) {
        return fetchVideoDataEntriesForSubpart(String(sp.subpart_id), true);
    }));

    var rows = [];
    subparts.forEach(function (sp, idx) {
        var entries = lists[idx];
        var stream = pickStreamFromStreams(streams, sp.subpart_id);
        if (!Array.isArray(entries) || !stream || !stream.playlistfile) {
            return;
        }
        entries.forEach(function (e) {
            if (!e || e.type !== 'COMPETITOR') {
                return;
            }
            var sec = typeof e.second === 'number' ? e.second : parseFloat(String(e.second));
            if (!Number.isFinite(sec) || sec < 0) {
                return;
            }
            var horse = (e.horse && e.horse.name && e.horse.name.sport) || 'Unknown horse';
            var rider = (e.rider && e.rider.name) || 'Unknown rider';
            var partLabel = sp.subpart_title || ('Part ' + (idx + 1));
            rows.push({
                number: e.headnumber,
                main: horse,
                sub: rider + (multipart ? '  •  ' + partLabel : ''),
                right: formatClock(sec),
                flag: e.rider && e.rider.nation && e.rider.nation.flag_image,
                playlistfile: stream.playlistfile,
                seconds: sec
            });
        });
    });
    return rows;
}

// The site is a Next.js app: its page data is in self.__next_f.push([1,"<escaped text>"]) scripts.
function nextDataFromHtml(html) {
    var re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
    var text = '';
    var m;
    while ((m = re.exec(html || '')) !== null) {
        try { text += JSON.parse(m[1]); } catch (e) { /* skip a malformed chunk */ }
    }
    return text;
}

// Every array stored under "<key>": in the page data, flattened into one list.
function arraysFromNextData(text, key) {
    var found = [];
    var marker = '"' + key + '":[';
    var from = 0;
    var at;
    while ((at = text.indexOf(marker, from)) !== -1) {
        var start = at + marker.length - 1;
        var depth = 0;
        var inString = false;
        var i = start;
        for (; i < text.length; i++) {
            var c = text[i];
            if (inString) {
                if (c === '\\') { i++; } else if (c === '"') { inString = false; }
            } else if (c === '"') {
                inString = true;
            } else if (c === '[' || c === '{') {
                depth++;
            } else if ((c === ']' || c === '}') && --depth === 0) {
                break;
            }
        }
        try { found = found.concat(JSON.parse(text.slice(start, i + 1))); } catch (e) { /* not plain JSON */ }
        from = start + 1;
    }
    return found;
}

// "Thu, 24 Dec, 14:30", in the phone's own language and order.
function formatStart(date) {
    return new Date(date).toLocaleString([], {
        weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
}

// Competition id -> the organiser's start list / results page, as read from event pages.
var resultsUrls = {};

function resultsRow(url) {
    return /^https?:\/\//i.test(url || '') ? [{ kind: 'link', main: 'Start list & results ↗', url: url }] : [];
}

// A competition link opened directly has not been through its event page: read it from its own.
async function resultsUrlFor(partId, pageUrl) {
    if (!(partId in resultsUrls)) {
        var html = await doFetchRawWithCors(pageUrl, true);
        parseEventPage(html);
        // Competition pages are still the old server-rendered ones: the link is a plain anchor.
        var anchor = /class="video-links">\s*<a href="([^"]+)"/.exec(html || '');
        if (!(partId in resultsUrls) && anchor) {
            resultsUrls[partId] = anchor[1];
        }
    }
    return resultsUrls[partId];
}

// Event pages carry "competitions" (sport events) or "episodes" (series). Returns the live
// arenas, the recordings, and the raw competitions. streamId is the /live/<id> id.
function parseEventPage(html) {
    var text = nextDataFromHtml(html);
    var idMatch = text.match(/"eventId":"(\d+)"/);
    var competitions = arraysFromNextData(text, 'competitions').filter(function (c) { return c && c.partId; });
    var live = [];
    var recordings = [];
    var seen = {};

    function addRecording(item, url) {
        if (seen[item.partId]) {
            return;
        }
        seen[item.partId] = true;
        var start = item.startDate ? new Date(item.startDate) : null;
        // The fence height is only written inside the title ("... 1,25m - 2.400€ ...").
        var height = /(\d[.,]\d{1,2}) ?m\b/i.exec(item.title || '');
        recordings.push({
            day: start ? start.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) : '',
            dayOrder: start ? start.getTime() : 0,
            height: height ? Number(height[1].replace(',', '.')).toFixed(2) + ' m' : '',
            main: item.title || ('Competition ' + item.partId),
            sub: [item.startDate ? formatStart(item.startDate) : '', item.channelName].filter(Boolean).join('  •  '),
            streamId: item.streamId,
            url: url
        });
    }

    competitions.forEach(function (c) {
        if (c.resultsUrl) {
            resultsUrls[c.partId] = c.resultsUrl;
        }
        if (c.isLive && c.streamId) {
            if (!live.some(function (l) { return l.channelId === String(c.streamId); })) {
                live.push({
                    main: 'Watch live',
                    sub: [c.title, c.channelName].filter(Boolean).join('  •  ') || 'Live arena stream',
                    kind: 'live',
                    channelId: String(c.streamId)
                });
            }
        } else if (c.isOnDemandAvailable && idMatch) {
            addRecording(c, 'https://www.clipmyhorse.tv/en_US/ondemand/event/' + idMatch[1] + '/competition/' + c.partId);
        }
    });
    arraysFromNextData(text, 'episodes').forEach(function (e) {
        if (e && e.partId && e.href) {
            addRecording(e, new URL(e.href, 'https://www.clipmyhorse.tv').href);
        }
    });

    return { live: live, recordings: recordings, competitions: competitions };
}

// Whether a live playlist still answers; a finished event's CDN host errors or hangs.
async function playlistResponds(playlistUrl) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, 6000);
    try {
        return (await fetch(playlistUrl, { signal: controller.signal })).ok;
    } catch (e) {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

// ---------------------------------------------------------------------------
// Live competition: the competitors' timeline (same videodata as archives) for the
// live stream's current subpart, with a details view per horse/rider.
// ---------------------------------------------------------------------------

// A heading and its label/value pairs, leaving out the empty ones.
function buildDetailSection(title, pairs) {
    var $dl = $('<dl>');
    pairs.forEach(function (pair) {
        if (pair[1] != null && String(pair[1]).trim() !== '') {
            $dl.append($('<dt>').text(pair[0])).append($('<dd>').text(String(pair[1])));
        }
    });
    return $dl.children().length ? $('<h3>').text(title).add($dl) : $();
}

// Three generations: sire/dam, their parents, and theirs. Names come from the API, so
// everything goes in as text, never markup.
var PEDIGREE_LINES = [
    ['father', [['father_father', ['father_father_father', 'father_father_mother']],
                ['father_mother', ['father_mother_father', 'father_mother_mother']]]],
    ['mother', [['mother_father', ['mother_father_father', 'mother_father_mother']],
                ['mother_mother', ['mother_mother_father', 'mother_mother_mother']]]]
];

function buildPedigreeTable(pedigree) {
    var nameOf = function (key) {
        return (pedigree[key] && pedigree[key].name) || '—';
    };
    var $table = $('<table class="pedigree">');
    PEDIGREE_LINES.forEach(function (line) {
        var parentKey = line[0];
        var grands = line[1];
        var first = true;
        grands.forEach(function (g) {
            g[1].forEach(function (greatKey, i) {
                var $tr = $('<tr>').addClass('line-' + parentKey);
                if (first) {
                    $tr.append($('<td rowspan="4" class="parent">')
                        .append($('<small>').text(parentKey === 'father' ? 'Sire' : 'Dam'))
                        .append(document.createTextNode(nameOf(parentKey))));
                    first = false;
                }
                if (i === 0) {
                    $tr.append($('<td rowspan="2">').text(nameOf(g[0])));
                }
                $tr.append($('<td>').text(nameOf(greatKey)));
                $table.append($tr);
            });
        });
    });
    return $table;
}

function buildCompetitorDetail(entry) {
    var horse = entry.horse || {};
    var rider = entry.rider || {};
    var $box = $('<div>').append(buildDetailSection('Horse', [
        ['Name', horse.name && (horse.name.sport || horse.name.breed)],
        ['Breed', horse.breed && horse.breed.name],
        ['Colour', horse.color],
        ['Gender', horse.gender && horse.gender.value],
        ['Born', horse.birth_date && horse.birth_date.year],
        ['FEI id', horse.fei_id],
        ['Passport / UELN', horse.iso_code],
        ['Breeder', horse.breeder && horse.breeder.name]
    ]));
    if (horse.pedigree) {
        $box.append($('<h3>').text('Pedigree'), buildPedigreeTable(horse.pedigree));
    }
    return $box.append(buildDetailSection('Rider', [
        ['Name', rider.name],
        ['Club', rider.club],
        ['Nation', rider.nation && rider.nation.iso_code]
    ]));
}

// ---- live socket (wss://websocket.cmh.tv/) --------------------------------------------------
// Subscribing to a channel answers with its history: one `showid` event per thing put on
// screen, each with the Unix time it appeared. injecttype 1 is a rider (with the full
// `chapter`: rider, horse, pedigree), 2 is a break.

function cmhDeviceId() {
    try {
        var id = localStorage.getItem('cmh-device-id');
        if (!id) {
            id = 'cmh_' + (window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
            localStorage.setItem('cmh-device-id', id);
        }
        return id;
    } catch (e) {
        return 'cmh_' + String(Date.now());
    }
}

// Resolves with the history array, or null (refused, closed, timed out, nothing sent).
function fetchLiveHistory(channelId, timeoutMs) {
    return new Promise(function (resolve) {
        var ws = null;
        var done = false;
        var timer = null;
        function finish(value) {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            try { if (ws) { ws.close(); } } catch (e) { /* already closed */ }
            resolve(value);
        }
        timer = setTimeout(function () { finish(null); }, timeoutMs || 8000);
        try {
            ws = new WebSocket('wss://websocket.cmh.tv/');
        } catch (e) {
            return finish(null);
        }
        ws.onopen = function () {
            ws.send(JSON.stringify({
                action: 'subscribe',
                data: { channelId: String(channelId), userId: 'cmhuser', deviceId: cmhDeviceId(), isUnlimited: false }
            }));
        };
        ws.onmessage = function (ev) {
            var msg;
            try { msg = JSON.parse(ev.data); } catch (e) { return; }
            if (msg && msg.type === 'history' && Array.isArray(msg.history)) {
                finish(msg.history);
            }
        };
        ws.onerror = function () { finish(null); };
        ws.onclose = function () { finish(null); };
    });
}

// The site's own "?head_number=920" jump: which rider is wanted, as a string.
function headNumberOf(url) {
    try {
        var n = new URL(url).searchParams.get('head_number');
        return n ? String(n).trim() : '';
    } catch (e) {
        return '';
    }
}

// The socket's short pedigree keys on the same shape buildPedigreeTable reads:
// v/m sire and dam, vv/vm sire's parents, mv/mm dam's parents, mmv/mmm dam's dam's parents.
function pedigreeFromChapterHorse(h) {
    var n = function (v) { return v ? { name: v } : undefined; };
    return {
        father: n(h.v), mother: n(h.m),
        father_father: n(h.vv), father_mother: n(h.vm),
        mother_father: n(h.mv), mother_mother: n(h.mm),
        mother_mother_father: n(h.mmv), mother_mother_mother: n(h.mmm)
    };
}

function buildChapterDetail(ch) {
    var horse = ch.horse || {};
    var $box = $('<div>').append(buildDetailSection('Horse', [
        ['Name', horse.sport_name || horse.breed_name],
        ['Breed', horse.breed_en || horse.breed_name],
        ['Colour', horse.color_en],
        ['Gender', horse.gender_en],
        ['Born', horse.born],
        ['FEI id', horse.fei_id],
        ['Passport / UELN', horse.iso],
        ['Breeder', horse.breeder]
    ]));
    if (['v', 'm', 'vv', 'vm', 'mv', 'mm', 'mmv', 'mmm'].some(function (k) { return horse[k]; })) {
        $box.append($('<h3>').text('Pedigree'), buildPedigreeTable(pedigreeFromChapterHorse(horse)));
    }
    return $box.append(buildDetailSection('Rider', [
        ['Name', ch.rider],
        ['Club', ch.club],
        ['Nation', ch.nation_title_en || ch.nation]
    ]));
}

function buildLiveRowsFromHistory(history) {
    return history
        .filter(function (e) {
            return e && e.type === 'showid' && e.injecttype === 1 && e.chapter && typeof e.timestamp === 'number';
        })
        .sort(function (a, b) { return a.timestamp - b.timestamp; })
        .map(function (e) {
            var ch = e.chapter;
            var horse = (ch.horse && (ch.horse.sport_name || ch.horse.breed_name)) || 'Unknown horse';
            return {
                kind: 'competitor',
                number: ch.head_nr,
                main: horse,
                sub: (ch.rider || 'Unknown rider') + (ch.nation ? '  •  ' + ch.nation : ''),
                flag: ch.nation_image,
                right: new Date(e.timestamp * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                timestamp: e.timestamp,
                headNumber: ch.head_nr ? String(ch.head_nr) : '',
                detail: function () { return buildChapterDetail(ch); }
            };
        });
}

function buildLiveCompetitorRows(entries) {
    return entries
        .filter(function (e) {
            return e && e.type === 'COMPETITOR' && typeof e.second === 'number' && e.second >= 0;
        })
        .sort(function (a, b) { return a.second - b.second; })
        .map(function (e) {
            var horse = (e.horse && e.horse.name && (e.horse.name.sport || e.horse.name.breed)) || 'Unknown horse';
            var rider = (e.rider && e.rider.name) || 'Unknown rider';
            var nation = e.rider && e.rider.nation && e.rider.nation.iso_code;
            return {
                kind: 'competitor',
                number: e.headnumber,
                main: horse,
                sub: rider + (nation ? '  •  ' + nation : ''),
                right: formatClock(e.second),
                flag: e.rider && e.rider.nation && e.rider.nation.flag_image,
                seconds: e.second,
                detail: function () { return buildCompetitorDetail(e); }
            };
        });
}

// The event's official start/result lists live on longinestiming.com; the page links them
// per competition. Which one is "this" competition is not marked, so all are offered.
function parseLonginesLinks(html) {
    var found = {};
    var re = /https:\/\/www\.longinestiming\.com\/[^\s"'\\<>]+/g;
    var m;
    while ((m = re.exec(html || '')) !== null) {
        found[m[0]] = true;
    }
    return Object.keys(found).map(function (u) {
        var base = u.split('/').pop().replace(/\.html?$/i, '');
        var mm = /^(startlist|resultlist)_(\d+)$/.exec(base);
        var label = mm ? (mm[1] === 'startlist' ? 'Start list' : 'Result list') + ' #' + mm[2] : base || u;
        return { kind: 'link', main: label + ' ↗', url: u };
    });
}

async function showLivePicker(parsedUrl, url) {
    var playerdataUrl = playerdataUrlForParsed(parsedUrl);
    var results = await Promise.all([
        doFetchWithCors(playerdataUrl, true),
        doFetchRawWithCors(url, true)
    ]);
    var response = results[0];
    var html = results[1];
    if (!response) {
        displayError('Could not load playlist metadata. Check your connection or try again.');
        return;
    }

    // An event page has a name of its own; only a /live/ link is named after what is on.
    if ((parseCMPonyUrl(url) || {}).type === 'C') {
        nameUrl(url, response.competition_title);
    }

    var stream = pickStreamFromStreams(response.streams, response.current_subpart_id || null)
        || (response.streams && response.streams[0]);
    var subpartId = stream && stream.subpart_id;

    // A finished /live/<id> link still gets playerdata, but its playlist is gone: offer that
    // arena's recordings instead of opening a dead player.
    var page = parseEventPage(html);
    var ofThisStream = function (c) { return String(c.streamId) === String(parsedUrl.event_channel_id); };
    var recordings = page.recordings.filter(ofThisStream);
    if (recordings.length && !page.competitions.some(function (c) { return c.isLive && ofThisStream(c); })
        && !(stream && stream.playlistfile && await whileCurrent(playlistResponds(stream.playlistfile)))) {
        return showPicker('Live has ended — recordings', recordings, function (row) {
            browseAndPlay(row.url);
        }, { unit: 'recording' });
    }

    // The live socket has the real wall-clock time each rider appeared, which the player
    // turns into a DVR start. Without it (socket refused, e.g. by origin) fall back to the
    // timeline the archive uses, whose offsets a live playlist cannot reach back to.
    var history = stream && stream.channel_id ? await whileCurrent(fetchLiveHistory(stream.channel_id)) : null;
    var competitors = history ? buildLiveRowsFromHistory(history) : [];
    if (!competitors.length) {
        var entries = subpartId ? await fetchVideoDataEntriesForSubpart(String(subpartId), true) : null;
        competitors = entries ? buildLiveCompetitorRows(entries) : [];
    }
    var current = page.competitions.filter(function (c) { return c.isLive && ofThisStream(c); })[0];
    var links = resultsRow(current && current.resultsUrl).concat(parseLonginesLinks(html));

    // A link with ?head_number=<n> (the site's own "jump to this rider") goes straight there.
    var wanted = headNumberOf(url);
    if (wanted && stream && stream.playlistfile) {
        var hits = competitors.filter(function (r) { return r.headNumber === wanted && r.timestamp; });
        if (hits.length) {
            return navigateToPlayer(stream.playlistfile, undefined, url, hits[hits.length - 1].timestamp);
        }
    }

    if (!competitors.length && !links.length) {
        // Nothing to browse: behave exactly as before.
        return handlePlayerRedirect(parsedUrl, response, url);
    }

    var picks = [{ kind: 'live', main: 'Watch live', sub: response.competition_title || 'Live stream' }]
        .concat(competitors, links);
    showPicker(response.competition_title || 'Live competition', picks, function (row) {
        if (row.kind === 'competitor' && stream && stream.playlistfile) {
            navigateToPlayer(stream.playlistfile, row.timestamp ? undefined : row.seconds, url, row.timestamp);
        } else {
            handlePlayerRedirect(parsedUrl, response, url);
        }
    }, { unit: 'rider', poster: response.poster_url });
}

// Entry point for the Play button: offers a picker when the URL points at something
// browsable (an event's competitions, a competition's competitors) and otherwise falls
// straight through to the existing resolve-and-navigate path.
async function browseAndPlay(url) {
    var parsedUrl = parseCMPonyUrl(url);
    if (!parsedUrl) {
        return fetchPlayerData(url);
    }

    if (parsedUrl.type === 'D') {
        var html = await doFetchRawWithCors(url, true);
        if (!html) {
            displayError('Could not load the event page. Check your connection or try again.');
            return;
        }

        var page = parseEventPage(html);
        var picks = page.live.concat(page.recordings);

        if (!picks.length) {
            displayError('Nothing on this event page is live or available on demand right now.');
            return;
        }

        showPicker('Competitions', picks, function (row) {
            if (row.kind === 'live') {
                // Through the live list (past riders, jump to their time), not straight to live.
                showLivePicker({ type: 'C', eventId: '14178', event_channel_id: row.channelId }, url);
            } else {
                browseAndPlay(row.url);
            }
        }, { unit: 'competition' });
        return;
    }

    if (parsedUrl.type === 'C') {
        return showLivePicker(parsedUrl, url);
    }

    if (parsedUrl.type === 'A') {
        var playerdataUrl = playerdataUrlForParsed(parsedUrl);
        var response = await doFetchWithCors(playerdataUrl);
        if (!response) {
            return;
        }

        nameUrl(url, response.competition_title);
        var found = await Promise.all([
            buildCompetitorRows(response),
            resultsUrlFor(String(response.part_id), url)
        ]);
        var rows = found[0];
        if (!rows.length) {
            // No horse/rider timeline for this competition; behave exactly as before.
            return handlePlayerRedirect(parsedUrl, response, url);
        }

        var competitorPicks = [{ main: 'Start from the beginning', kind: 'start' }]
            .concat(rows, resultsRow(found[1]));
        showPicker(response.competition_title || 'Pick a horse / rider', competitorPicks, function (row) {
            if (row.kind === 'start') {
                handlePlayerRedirect(parsedUrl, response, url);
            } else {
                navigateToPlayer(row.playlistfile, row.seconds, url);
            }
        }, { unit: 'rider', poster: response.poster_url });
        return;
    }

    return fetchPlayerData(url);
}

// Shows the message where the viewer is looking: in the picker when it is open (its list stays,
// so another row can be tried), on the home card otherwise.
function displayError(message) {
    console.warn("fetchPlayerData", message);
    endLoading();
    var inPicker = pickerIsOpen();
    $(inPicker ? '#picker-error-message' : '#alert-message').text(message);
    $(inPicker ? '#picker-error' : '#alert-box').prop('hidden', false);
}

$(window).on('load', function () {
    var $link = $('#m3u8-placeholder');
    $link.val(localStorage.getItem('m3u8-link') || '');
    wirePicker();
    renderRecent();

    $('#paste-btn').on('click', async function () {
        try {
            const clipboardText = await navigator.clipboard.readText();
            $link.val(clipboardText);
            localStorage.setItem('m3u8-link', clipboardText);
            hideErrors();
        } catch (err) {
            console.error('Failed to read clipboard contents: ', err);
            displayError('Could not read the clipboard. Long-press the box and choose Paste.');
        }
    });
    $('#play-btn').on('click', function () {
        if (!$link.val().trim()) {
            displayError('Paste a clipmyhorse or m3u8 link first.');
            return;
        }
        openLink($link.val());
    });
    $link.on('keydown', function (e) {
        if (e.key === 'Enter' && !$('#play-btn').prop('disabled')) {
            this.blur();
            $('#play-btn').trigger('click');
        }
    });
    $('#clear-btn').on('click', function () {
        $link.val('').trigger('focus');
        localStorage.removeItem('m3u8-link');
    });
    $('#alert-close').on('click', hideErrors);
    $('#history-btn').on('click', showHistoryPicker);

    // Back from the player with the page restored as it was left: mid-loading.
    window.addEventListener('pageshow', function (e) {
        if (e.persisted) {
            endLoading();
            renderRecent();
        }
    });

    // Only meaningful once CI has substituted a real sha into it.
    var stamp = document.getElementById('build-stamp');
    if (stamp && stamp.textContent.indexOf('__BUILD__') !== -1) {
        stamp.style.display = 'none';
    }

    // Reloaded with a picker entry on top (its lists are gone): this is the home card again.
    if (pickerLevel()) {
        window.history.replaceState(null, '');
    }

    // The player page's home button returns here as ?u=<original url> so the
    // same event/competition can be reopened and a different entry picked.
    var returnUrl = new URLSearchParams(window.location.search).get('u');
    if (returnUrl) {
        window.history.replaceState(null, '', window.location.pathname);
        openLink(returnUrl);
    }
});

/*
Test the function with an example URL
const testUrlA = 'https://www.clipmyhorse.tv/en_US/ondemand/event/13934/competition/266802';
fetchPlayerData(testUrlA);
start_at is a videodata entry id; seconds come from https://d3j92f3aek4h9x.cloudfront.net/en/us/videodata/{subpart_id}
// Test with Type A, Type B, and Type C URLs
const urlA(archive) = 'https://www.clipmyhorse.tv/en_US/ondemand/event/13934/competition/266802';
const urlAWithStart(archive) = 'https://www.clipmyhorse.tv/en_US/ondemand/event/13934/competition/266802?start_at=10690213';
const urlB(horse) = 'https://www.clipmyhorse.tv/pt_BR/horse/9a3ab1ad-6ae0-42fb-b2e7-7c69b806584c#65';
const urlC(live) = 'https://www.clipmyhorse.tv/en_US/live/19395/international-24-7-clipmyhorse-tv-global-highlights-from-sport-breeding-academy-and-entertainment';
*/
