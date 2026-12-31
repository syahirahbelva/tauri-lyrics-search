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
            maxChars: 4500,
            cache: {}
        };
    }
    if (!context.extensionSettings[EXTENSION_NAME].cache) {
        context.extensionSettings[EXTENSION_NAME].cache = {};
    }
    return context.extensionSettings[EXTENSION_NAME];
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
    return combined.slice(0, maxChars || 4500).trim();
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
    const cacheKey = `${query.toLowerCase()}_${settings.maxChars || 4500}`;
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
            toastr.success('Full lyrics injected into context!', 'Tauri Lyrics Search');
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
                    <input id="tls_apikey" type="password" class="text_pole" placeholder="tvly-..." value="${settings.apiKey || ''}" />
                </div>
                <div style="margin-top:8px;">
                    <label for="tls_maxchars">Max Characters (Recommended 4500):</label>
                    <input id="tls_maxchars" type="number" class="text_pole" value="${settings.maxChars || 4500}" />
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
            toastr.warning('Please enter your OOC instruction in the chat box first!', 'Dog OOC');
            return;
        }

        textarea.val('');
        textarea.trigger('input');

        await handleLyricsInjection(rawInput, settings, context);

        const cleanOoc = cleanOocText(rawInput);
        if (cleanOoc) {
            context.setExtensionPrompt(OOC_PROMPT_KEY, `[OOC Director Instruction: ${cleanOoc}]`, 1, 1);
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
        settings.maxChars = Number($(this).val()) || 4500;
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

    context.eventSource.on(context.eventTypes.MESSAGE_SENT, async (messageId) => {
        const chat = context.chat;
        const msg = chat[messageId];
        if (!msg || !msg.is_user || !msg.mes) return;

        context.setExtensionPrompt(OOC_PROMPT_KEY, '', 1, 1);
        await handleLyricsInjection(msg.mes, settings, context);
    });
});
