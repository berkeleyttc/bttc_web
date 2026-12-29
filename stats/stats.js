// Shared by the three stats pages.
// The proxy adds the API key on the server; no credential belongs in this folder.
const STATS_API = '/.netlify/functions/api/stats';

/** Returns the JSON of a stats request, or throws an error that can be shown to the visitor */
async function getStats(path) {
    let response, data;
    try {
        response = await fetch(STATS_API + path);
        data = await response.json();
    } catch (e) {
        throw new Error('Stats are not available right now. Please try again later.');
    }
    if (!response.ok || data.error) {
        throw new Error(response.status === 404 && data.error
            ? data.error : 'Stats are not available right now. Please try again later.');
    }
    return data;
}

/** The last part of the address: /stats/player/Lee%2C%20Bunny gives "Lee, Bunny" */
function nameFromAddress(prefix) {
    const part = window.location.pathname.slice(prefix.length).replace(/\/$/, '');
    try {
        return decodeURIComponent(part);
    } catch (e) {
        return part;  // not valid encoding, so show it as it is
    }
}

/** The API finds a player whatever the capitals in the address, and answers with the stored name */
function sameName(a, b) {
    return Boolean(a && b) && a.toLowerCase() === b.toLowerCase();
}

/** Safe in text and in quoted attributes */
function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return String(text).replace(/[&<>"']/g, c => entities[c]);
}

/** Shows an error inside one section of a page; without a message, removes it */
function sectionError(sectionId, message) {
    const section = document.getElementById(sectionId);
    let box = section.querySelector('.section-error');
    if (!message) {
        if (box) box.remove();
        return;
    }
    if (!box) {
        box = document.createElement('div');
        box.className = 'error section-error';
        section.appendChild(box);
    }
    box.textContent = message;
}
