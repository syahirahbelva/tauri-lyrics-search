const EXTENSION_NAME = 'tauri-lyrics-search';
const LYRICS_PROMPT_KEY = 'tauri_lyrics_injection';
const OOC_PROMPT_KEY = 'tauri_hidden_ooc_injection';
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getSettings() {
    const context = SillyTavern.getContext();
    if (!context.extensionSettings[EXTENSION_NAME]) {
        context.extensionSettings[EXTENSION_NAME] = {
            apiKey: '',
            enabled: true,
            maxChars: 8000,
            cache: {}
        };
    }
    if (!context.extensionSettings[EXTENSION_NAME].cache) {
        context.extensionSettings[EXTENSION_NAME].cache = {};
    }
    const saved = context.extensionSettings[EXTENSION_NAME];
    if (!saved.migratedMaxChars) {
        if (saved.maxChars === 4500) saved.maxChars = 8000;
        saved.migratedMaxChars = true;
        context.saveSettingsDebounced();
    }
    for (const [key, item] of Object.entries(saved.cache)) {
        if (Date.now() - item.ts >= CACHE_TTL_MS) delete saved.cache[key];
    }
    return saved;
}

async function fetchLyricsFromTavily(query, apiKey, maxChars) {
    const host = ['api', 'tavily', 'com'].join('.');
    const endpoint = 'https://' + host + '/search';
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey.trim()}`
        },
        body: JSON.stringify({
            query: query,
            search_depth: 'basic',
            include_answer: true,
            include_raw_content: true,
            max_results: 3
        })
    });

    if (!response.ok) {
        throw new Error(`Tavily HTTP ${response.status}`);
    }

    const data = await response.json();
    let combined = '';
    if (data.answer) {
        combined += `Summary:\n${data.answer}\n\n`;
    }
    if (Array.isArray(data.results)) {
        for (const r of data.results) {
            const bodyText = r.raw_content || r.content || '';
            combined += `[${r.title}]\n${bodyText}\n\n`;
        }
    }
    return combined.slice(0, maxChars || 8000).trim();
}

function cleanOocText(rawText) {
    return rawText
        .replace(/`[^`]+`/g, '')
        .replace(/^\s*\(\(\s*OOC\s*:\s*/i, '')
        .replace(/\)\)\s*$/g, '')
        .replace(/^ooc\s*:\s*/i, '')
        .trim();
}

async function handleLyricsInjection(rawText, settings, context) {
    if (!rawText) return;
    const match = rawText.match(/`([^`]+)`/);
    if (!match || !settings.enabled || !settings.apiKey) return;

    const query = match[1].trim();
    context.setExtensionPrompt(LYRICS_PROMPT_KEY, '', 1, 2);
    const cacheKey = `${query.toLowerCase()}_${settings.maxChars || 8000}`;
    const now = Date.now();
    const cached = settings.cache[cacheKey];

    if (cached && (now - cached.ts < CACHE_TTL_MS)) {
        const injection = `***\nRelevant song lyrics from web search (${query}):\n${cached.text}\n***`;
        context.setExtensionPrompt(LYRICS_PROMPT_KEY, injection, 1, 2);
        toastr.success('Lyrics loaded from 7-day cache (0 credits)!', 'Tauri Lyrics Search');
        return;
    }

    try {
        toastr.info(`Searching full lyrics: ${query}...`, 'Tauri Lyrics Search');
        const lyricsText = await fetchLyricsFromTavily(query, settings.apiKey, settings.maxChars);
        if (lyricsText) {
            settings.cache[cacheKey] = { text: lyricsText, ts: now };
            context.saveSettingsDebounced();
            const injection = `***\nRelevant song lyrics from web search (${query}):\n${lyricsText}\n***`;
            context.setExtensionPrompt(LYRICS_PROMPT_KEY, injection, 1, 2);
            toastr.success('Lyrics search results injected into context!', 'Tauri Lyrics Search');
        } else {
            toastr.warning('No results found. Try another title or artist.', 'Tauri Lyrics Search');
        }
    } catch (err) {
        console.error('[Tauri Lyrics Search]', err);
        toastr.error(`Search failed: ${err.message}`, 'Tauri Lyrics Search');
    }
}

jQuery(async () => {
    const context = SillyTavern.getContext();
    const settings = getSettings();

    const settingsHtml = `
    <div id="tauri-lyrics-settings" class="extension_settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Tauri Lyrics Search & Dog OOC</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label">
                    <input id="tls_enabled" type="checkbox" ${settings.enabled ? 'checked' : ''} />
                    <span>Enable Backtick Lyrics Search</span>
                </label>
                <div style="margin-top:8px;">
                    <label for="tls_apikey">Tavily API Key (tvly-...):</label>
                    <input id="tls_apikey" type="password" class="text_pole" placeholder="tvly-..." value="${String(settings.apiKey || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" />
                </div>
                <div style="margin-top:8px;">
                    <label for="tls_maxchars">Max Characters (Recommended 8000):</label>
                    <input id="tls_maxchars" type="number" class="text_pole" value="${settings.maxChars || 8000}" />
                </div>
                <div style="margin-top:10px; display:flex; gap:6px; flex-wrap:wrap;">
                    <button id="tls_clear_ooc" class="menu_button" type="button">Clear Active OOC</button>
                    <button id="tls_clear_lyrics" class="menu_button" type="button">Clear Active Lyrics</button>
                    <button id="tls_clear_cache" class="menu_button" type="button">Clear Lyrics Cache</button>
                </div>
            </div>
        </div>
    </div>`;

    $('#extensions_settings2').append(settingsHtml);

    const dogBtnHtml = `<div id="tls_dog_btn" class="fa-solid fa-dog interactable" title="Send Hidden OOC (Persists on Swipe)" tabindex="0" style="cursor:pointer; display:flex; align-items:center; justify-content:center; padding:0 8px; font-size:1.1em;"></div>`;
    if ($('#send_but').length) {
        $('#send_but').before(dogBtnHtml);
    } else {
        $('#rightSendForm').prepend(dogBtnHtml);
    }

    $('#tls_dog_btn').on('click', async function () {
        const textarea = $('#send_textarea');
        const rawInput = (textarea.val() || '').trim();
        if (!rawInput) {
            if (settings.lastOoc) {
                textarea.val(settings.lastOoc);
                textarea.trigger('input');
                toastr.info('Last OOC restored. Edit it or press again to send.', 'Dog OOC');
                return;
            }
            toastr.warning('Please enter your OOC instruction in the chat box first!', 'Dog OOC');
            return;
        }

        settings.lastOoc = rawInput;
        context.saveSettingsDebounced();

        textarea.val('');
        textarea.trigger('input');

        await handleLyricsInjection(rawInput, settings, context);

        let cleanOoc = cleanOocText(rawInput);
        // A numbered list is a dice roll: the code picks one, not the model.
        // To play them all, write "semua", "urut", "all" or "in order" outside the list.
        const isOption = (line) => /^\s*\d+[.)]\s+\S/.test(line);
        const options = cleanOoc.split('\n').filter(isOption);
        const intro = cleanOoc.split('\n').filter((line) => !isOption(line)).join('\n').trim();
        if (options.length > 1 && !/\b(semua|semuanya|urut|berurutan|all|in order)\b/i.test(intro)) {
            const picked = options[Math.floor(Math.random() * options.length)].trim();
            cleanOoc = `${intro}\nThe dice already chose. Play only this one: ${picked.replace(/^\d+[.)]\s+/, '')}`;
            toastr.info(`Random pick: ${picked}`, 'Dog OOC');
        }
        if (cleanOoc) {
            context.setExtensionPrompt(OOC_PROMPT_KEY, `[OOC Director Instruction. The events below have NOT happened in the story yet, whatever tense they are written in. Your next reply must play out the stated events on-page, in order, in full scene detail and in character. Guidelines about style, sources or how to write are rules to follow, not events to act out. If the instruction offers options or asks you to pick one, choose exactly one that fits the scene best and play only that one; leave the others for later. Anything phrased as a question (such as will he, would they, can she) is not an order: decide it from the characters, their relationships and the current mood, and they may refuse, hesitate or do something else. Do not treat them as a recap, skip or summarize them, or jump ahead. Show each decision through the scene itself. End while still in that moment. Do not acknowledge, mention or reply to this instruction and write no OOC text; output only the reply itself.\n${cleanOoc}]`, 1, 0);
            toastr.success('Hidden OOC sent! (Persists on Swipe)', 'Dog OOC');
        }

        await context.generate('normal');
    });

    $('#tls_enabled').on('change', function () {
        settings.enabled = $(this).is(':checked');
        context.saveSettingsDebounced();
    });

    $('#tls_apikey').on('input', function () {
        settings.apiKey = $(this).val().trim();
        context.saveSettingsDebounced();
    });

    $('#tls_maxchars').on('input', function () {
        settings.maxChars = Number($(this).val()) || 8000;
        context.saveSettingsDebounced();
    });

    $('#tls_clear_ooc').on('click', function () {
        context.setExtensionPrompt(OOC_PROMPT_KEY, '', 1, 1);
        toastr.info('Active OOC cleared.', 'Dog OOC');
    });

    $('#tls_clear_lyrics').on('click', function () {
        context.setExtensionPrompt(LYRICS_PROMPT_KEY, '', 1, 2);
        toastr.info('Active lyrics cleared.', 'Tauri Lyrics Search');
    });

    $('#tls_clear_cache').on('click', function () {
        settings.cache = {};
        context.saveSettingsDebounced();
        toastr.info('7-day lyrics cache cleared.', 'Tauri Lyrics Search');
    });

    context.eventSource.on(context.eventTypes.CHAT_CHANGED, () => {
        context.setExtensionPrompt(OOC_PROMPT_KEY, '', 1, 0);
        context.setExtensionPrompt(LYRICS_PROMPT_KEY, '', 1, 2);
    });

    context.eventSource.on(context.eventTypes.MESSAGE_SENT, async (messageId) => {
        const chat = context.chat;
        const msg = chat[messageId];
        if (!msg || !msg.is_user || !msg.mes) return;

        context.setExtensionPrompt(OOC_PROMPT_KEY, '', 1, 1);
        await handleLyricsInjection(msg.mes, settings, context);
    });
});
