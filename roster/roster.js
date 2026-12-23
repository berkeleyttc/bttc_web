// BTTC Round Robin Roster
// Utilities loaded from bttc-utils.js: getErrorMessage, getFetchOptions, handleApiResponse, startRequest, readSchedule, isRosterVisible

const { createApp, ref, reactive, computed, onMounted, onUnmounted } = Vue;

// Time between updates of the list while the page is open
const ROSTER_REFRESH = ((typeof ENV !== 'undefined' && ENV.ROSTER_REFRESH_SECONDS) || 60) * 1000;
const ROSTER_RETRY = 15 * 1000;  // Time to the next try after one failed

const RosterApp = {
  setup() {
    // Load configuration constants from ENV (or use defaults)
    const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : 'http://0.0.0.0:8080';
    const supportPhone = typeof ENV !== 'undefined' ? ENV.SUPPORT_PHONE : '510-926-6913';
    const supportMethod = typeof ENV !== 'undefined' ? ENV.SUPPORT_METHOD : 'TEXT ONLY';
    const defaultPlayerCap = typeof ENV !== 'undefined' ? ENV.DEFAULT_PLAYER_CAP : 64;
    const fallbackPlayerCap = typeof ENV !== 'undefined' ? ENV.FALLBACK_PLAYER_CAP : 65;
    const devOverride = typeof ENV !== 'undefined' ? (ENV.DEV_OVERRIDE ?? false) : false;
    const registrationClosed = typeof ENV !== 'undefined' ? (ENV.REGISTRATION_CLOSED ?? false) : false;
    // API endpoint for fetching roster
    const API_URL = `${apiUrl}/rr/roster`;

    // Application state
    const players = ref([]);          // Array of player objects from API (roster only)
    const waitlist = ref([]);         // Array of players on waitlist
    const loading = ref(true);        // Loading state during API calls
    const error = ref('');            // Error message to display
    const capacity = ref({
      isAtCapacity: false,             // Whether event is at capacity
      confirmedCount: 0,              // Number of confirmed registrations
      playerCap: fallbackPlayerCap,   // Maximum capacity
      spotsAvailable: 0,              // Available spots remaining
      waitlistCount: 0,               // Number of people on waitlist
      eventOpen: true,                // Whether event is accepting registrations
      eventDate: null,                // Event date (ISO format YYYY-MM-DD)
      eventType: null,                // Event type (e.g., "rr", "tournament", "group_training")
      schedule: null                  // Registration hours from the API (see readSchedule), once loaded
    });
    const lastUpdated = ref({
      roster: null,                    // Timestamp when roster was last fetched
      capacity: null                   // Timestamp when capacity was last fetched
    });
    const currentSort = reactive({
      key: 'rating',                   // Column key being sorted (default: 'rating' for high to low)
      direction: 'desc'                // Sort direction: 'asc' or 'desc' (default: 'desc' for high to low)
    });
    const currentTime = ref(Date.now()); // Current time for countdown updates
    let timeIntervalId = null; // Interval ID for cleanup
    const updateFailed = ref(false);     // True when the last update failed
    let currentRequest = null;           // The update that is running (see startRequest)
    let refreshTimer = null;

    // NOTE: Capacity is now included in /rr/roster response
    // No need for separate /rr/capacity calls anymore

    // Loads the roster, and keeps it up to date: every minute, when registration
    // opens or closes, and (see onMounted) when the visitor returns to the tab.
    // Nothing is saved in the browser, so a reload always shows the latest list.
    // Replaces an update that is still running: it may be stuck.
    const fetchRoster = async () => {
      // REGISTRATION_CLOSED hides the roster whatever the API says
      if (registrationClosed && !devOverride) {
        loading.value = false;
        players.value = [];
        return;
      }
      currentRequest?.cancel();
      const request = currentRequest = startRequest();

      try {
        const response = await fetch(API_URL, getFetchOptions({ signal: request.signal }));
        const data = await handleApiResponse(response);
        if (request !== currentRequest) return;

        // New API response structure: { roster: [], waitlist: [], capacity: {} }
        // Handle both new format (object with roster key) and legacy format (direct array) for backward compatibility
        const rosterData = Array.isArray(data) ? data : (data.roster || []);
        const waitlistData = Array.isArray(data.waitlist) ? data.waitlist : [];

        // Validate response format (should be array of players)
        if (!Array.isArray(rosterData)) {
          throw new Error('Invalid roster data format received from server.');
        }

        const now = Date.now();

        // Extract capacity from roster response (new API always includes capacity)
        let capacityData = null;
        if (data.capacity) {
          capacityData = {
            isAtCapacity: !!data.capacity.roster_full,
            confirmedCount: Number(data.capacity.confirmed_count || 0),
            playerCap: Number(data.capacity.player_cap || defaultPlayerCap),
            spotsAvailable: Number(data.capacity.spots_available || 0),
            waitlistCount: Number(data.capacity.waitlist_count || 0),
            eventOpen: !!data.capacity.event_open,
            eventDate: data.capacity.event_date || null,
            eventType: data.capacity.event_type || null,
            schedule: readSchedule(data.capacity)
          };

          capacity.value = capacityData;
          lastUpdated.value.capacity = now;

        } else {
          // If capacity not included (should not happen with new API), continue without capacity
        }

        // Set players and waitlist state with fresh data and timestamp
        players.value = rosterData;
        waitlist.value = waitlistData;

        // Apply default sort (rating high to low)
        applySort();

        lastUpdated.value.roster = now;
        error.value = '';
        updateFailed.value = false;
      } catch (err) {
        if (request !== currentRequest) return;
        // No event has been created yet
        if (err.response?.status === 404) {
          capacity.value.schedule = readSchedule({});
          error.value = '';
          updateFailed.value = false;
          return;
        }
        updateFailed.value = true;

        // A list already on screen is better than none
        if (!lastUpdated.value.roster) error.value = getErrorMessage(err, 'loading roster');
      } finally {
        request.done();
        if (request === currentRequest) {
          loading.value = false;
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(fetchRoster, updateFailed.value ? ROSTER_RETRY : timeToNextCheck(capacity.value.schedule, ROSTER_REFRESH));
        }
      }
    };

    /**
     * Applies the current sort state to the players array
     * Helper function to sort players based on currentSort state
     */
    const applySort = () => {
      if (!currentSort.key || players.value.length === 0) {
        return;
      }

      const key = currentSort.key;
      const sorted = [...players.value].sort((a, b) => {
        let valA = a[key] || '';
        let valB = b[key] || '';

        // Handle date sorting for 'registered_at' column
        // Convert to Date objects for proper date comparison
        if (key === 'registered_at') {
          valA = new Date(valA);
          valB = new Date(valB);
        } else if (key === 'rating') {
          // Numeric comparison for rating column
          valA = Number(valA) || 0;
          valB = Number(valB) || 0;
        } else if (key === 'status') {
          // Normalize null/undefined to 'pending' for sorting
          valA = (a.status ?? 'pending').toString().toLowerCase();
          valB = (b.status ?? 'pending').toString().toLowerCase();
        } else {
          // String comparison for other fields (case-insensitive)
          valA = valA.toString().toLowerCase();
          valB = valB.toString().toLowerCase();
        }

        // Compare values based on sort direction
        if (valA < valB) {
          return currentSort.direction === 'asc' ? -1 : 1;
        }
        if (valA > valB) {
          return currentSort.direction === 'asc' ? 1 : -1;
        }
        return 0;
      });

      players.value = sorted;
    };

    /**
     * Sorts the roster by the specified column
     *
     * BEHAVIOR:
     * - Clicking same column toggles sort direction (asc ↔ desc)
     * - Clicking different column sets it as sort key with asc direction
     * - Handles date sorting for 'registered_at' column
     * - Handles string sorting for other columns (case-insensitive)
     *
     * SORT LOGIC:
     * - First click: Sort ascending
     * - Second click (same column): Sort descending
     * - Click different column: Sort ascending
     *
     * @param {string} key - The column key to sort by (e.g., 'first_name', 'bttc_id', 'registered_at')
     */
    const sortBy = (key) => {
      // Toggle sort direction if clicking the same column
      // Otherwise, start with ascending
      if (currentSort.key === key && currentSort.direction === 'asc') {
        currentSort.direction = 'desc';
      } else {
        currentSort.direction = 'asc';
      }

      // Set the current sort key
      currentSort.key = key;

      // Apply the sort
      applySort();
    };

    /**
     * Gets the CSS class for a column header based on current sort state
     *
     * BEHAVIOR:
     * - If column is not currently sorted: returns 'sortable'
     * - If column is sorted ascending: returns 'sortable sorted-asc'
     * - If column is sorted descending: returns 'sortable sorted-desc'
     *
     * Used to style column headers with sort indicators (arrows).
     *
     * @param {string} key - The column key (e.g., 'first_name', 'bttc_id', 'registered_at')
     * @returns {string} - CSS class name(s) for the column header
     */
    // Tells screen readers which column the table is sorted by
    const getAriaSort = (key) => {
      if (currentSort.key !== key) return 'none';
      return currentSort.direction === 'asc' ? 'ascending' : 'descending';
    };

    const getSortClass = (key) => {
      // If this column is not currently being sorted, just show it's sortable
      if (currentSort.key !== key) {
        return 'sortable';
      }
      // If this column is being sorted, add direction class
      return currentSort.direction === 'asc' ? 'sortable sorted-asc' : 'sortable sorted-desc';
    };

    /**
     * Formats a date string in PST/PDT timezone for user-friendly display
     *
     * FLOW:
     * 1. Parse date string from API (ISO format)
     * 2. Convert to PST/PDT timezone (America/Los_Angeles)
     * 3. Format with user-friendly format: Nov 1, 2025, HH:MM:SS AM/PM PST/PDT
     * 4. Handle invalid dates gracefully (return original string)
     *
     * WHY: API returns dates in UTC/ISO format, but users expect PST/PDT times
     *
     * @param {string} dateString - Date string from API (ISO format)
     * @returns {string} - Formatted date string in PST/PDT (e.g., "Nov 1, 2025, 2:30:45 PM PST")
     */
    const formatDatePST = (dateString) => {
      if (!dateString) {
        return '';
      }

      try {
        const timezone = typeof ENV !== 'undefined' ? ENV.TIMEZONE : 'America/Los_Angeles';
        const date = new Date(dateString);

        // Check if date is valid
        if (isNaN(date.getTime())) {
          return dateString; // Return original if invalid
        }

        // Format date in PST/PDT timezone
        const formatted = date.toLocaleString("en-US", {
          timeZone: timezone,
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          second: '2-digit',
          hour12: true
        });

        // Get timezone abbreviation (PST/PDT)
        const timezoneAbbr = date.toLocaleTimeString("en-US", {
          timeZone: timezone,
          timeZoneName: 'short'
        }).split(' ').pop() || 'PST';

        // Combine formatted date with timezone
        const result = `${formatted} ${timezoneAbbr}`;

        return result;
      } catch (err) {
        return dateString; // Return original on error
      }
    };

    // Fetch roster when component mounts (when page loads)
    onMounted(async () => {
      // Timers stop while a phone sleeps or the tab is in the background
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') fetchRoster();
      });
      await fetchRoster();

      // Update current time every second for countdown display
      timeIntervalId = setInterval(() => {
        currentTime.value = Date.now();
      }, 1000);
    });

    // Clean up interval when component unmounts
    onUnmounted(() => {
      if (timeIntervalId) {
        clearInterval(timeIntervalId);
        timeIntervalId = null;
      }
    });

    // Computed properties (derived state from reactive data)

    /**
     * Computed: Whether there are any players in the roster
     * Used to conditionally show/hide roster table
     */
    const hasPlayers = computed(() => players.value.length > 0);

    /**
     * Computed: Whether there are any players on the waitlist
     * Used to conditionally show/hide waitlist table
     */
    const hasWaitlist = computed(() => waitlist.value.length > 0);

    /**
     * Computed: Total number of players registered (on roster)
     * Used in display: "X players registered"
     */
    const playerCount = computed(() => players.value.length);

    /**
     * Computed: Total number of players on waitlist
     */
    const waitlistCount = computed(() => waitlist.value.length);

    /**
     * Computed: Number of spots remaining before event reaches capacity
     * Calculated as: playerCap - confirmedCount
     * Returns 0 if already at/over capacity
     * Used in capacity banner display
     */
    const spotsRemaining = computed(() => {
      return Math.max(0, capacity.value.playerCap - capacity.value.confirmedCount);
    });

    /**
     * Formats a timestamp into a user-friendly "last updated" string
     * Shows relative time for recent updates (e.g., "5 seconds ago") or formatted time for older
     *
     * @param {number|null} timestamp - Timestamp in milliseconds, or null if no data
     * @returns {string} - Formatted "last updated" string
     */
    const formatLastUpdated = (timestamp) => {
      if (!timestamp) return '';

      const now = Date.now();
      const age = now - timestamp;
      const seconds = Math.floor(age / 1000);
      const minutes = Math.floor(seconds / 60);
      const hours = Math.floor(minutes / 60);

      // Show relative time for recent updates (within 1 hour)
      if (seconds < 60) {
        return seconds <= 1 ? 'just now' : `${seconds} second${seconds !== 1 ? 's' : ''} ago`;
      } else if (minutes < 60) {
        return `${minutes} minute${minutes !== 1 ? 's' : ''} ago`;
      } else if (hours < 1) {
        return 'about an hour ago';
      }

      // For older data, show formatted time
      const timezone = typeof ENV !== 'undefined' ? ENV.TIMEZONE : 'America/Los_Angeles';
      const date = new Date(timestamp);
      return date.toLocaleString("en-US", {
        timeZone: timezone,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      });
    };

    /**
     * Computed: Formatted "last updated" string for roster data
     */
    const rosterLastUpdated = computed(() => {
      if (!lastUpdated.value.roster) return '';
      return formatLastUpdated(lastUpdated.value.roster);
    });

    /**
     * Computed: Formatted "last updated" string for capacity data
     */
    const capacityLastUpdated = computed(() => {
      if (!lastUpdated.value.capacity) return '';
      return formatLastUpdated(lastUpdated.value.capacity);
    });

    /**
     * Computed: Formatted event date in user-friendly format
     * Converts ISO date (YYYY-MM-DD) to "Month Day, Year" format (e.g., "Nov 2, 2025")
     * Returns empty string if no event date available
     */
    const formattedEventDate = computed(() => {
      if (!capacity.value.eventDate) return '';

      try {
        const date = new Date(capacity.value.eventDate + 'T00:00:00'); // Add time to avoid timezone issues

        // Check if date is valid
        if (isNaN(date.getTime())) {
          return '';
        }

        // Format date as "Month Day, Year" (e.g., "Nov 2, 2025")
        const formatted = date.toLocaleDateString("en-US", {
          month: 'short',
          day: 'numeric',
          year: 'numeric'
        });

        return formatted;
      } catch (err) {
        return '';
      }
    });

    /**
     * Computed property to get the day of the week from the event date
     * Returns abbreviated day name (e.g., "Fri", "Mon", "Sun")
     */
    const eventDayOfWeek = computed(() => {
      if (!capacity.value.eventDate) return '';

      try {
        const date = new Date(capacity.value.eventDate + 'T00:00:00'); // Add time to avoid timezone issues

        // Check if date is valid
        if (isNaN(date.getTime())) {
          return '';
        }

        // Format day as abbreviated day name (e.g., "Fri", "Mon", "Sun")
        const dayOfWeek = date.toLocaleDateString("en-US", {
          weekday: 'short'
        });

        return dayOfWeek;
      } catch (err) {
        return '';
      }
    });

    /**
     * Computed: Time until next roster update (in seconds)
     * Calculates remaining time until the next automatic update
     * Returns null if no roster data has been loaded yet
     */
    const nextUpdateIn = computed(() => {
      if (!lastUpdated.value.roster) return null;

      const now = currentTime.value;
      const lastUpdateTime = lastUpdated.value.roster;
      const age = now - lastUpdateTime;
      const remaining = ROSTER_REFRESH - age;

      // Due now
      if (remaining <= 0) return 0;

      return Math.ceil(remaining / 1000); // Return seconds
    });

    /**
     * Computed: Formatted "next update" string
     * Shows countdown until next update (e.g., "Next update in 30 seconds")
     * Returns empty string if no data available
     */
    const nextUpdateText = computed(() => {
      const seconds = nextUpdateIn.value;
      if (seconds === null) return '';
      if (updateFailed.value) return 'Could not update. Trying again...';

      if (seconds <= 0) {
        return 'Updating...';
      } else if (seconds < 60) {
        return `Next update in ${seconds} second${seconds !== 1 ? 's' : ''}`;
      } else {
        const minutes = Math.floor(seconds / 60);
        const remainingSeconds = seconds % 60;
        if (remainingSeconds === 0) {
          return `Next update in ${minutes} minute${minutes !== 1 ? 's' : ''}`;
        } else {
          return `Next update in ${minutes}m ${remainingSeconds}s`;
        }
      }
    });

    /**
     * Computed: Determine if we should show the closed message instead of roster
     * The roster is shown from when registration opens until the end of the day it closes
     * Priority order: DEV_OVERRIDE > REGISTRATION_CLOSED > the schedule from the API
     */
    const shouldShowClosedMessage = computed(() => {
      // Priority order: DEV_OVERRIDE > REGISTRATION_CLOSED > normal schedule
      // If DEV_OVERRIDE is true, always show roster (don't show closed message)
      if (devOverride) return false;

      // If REGISTRATION_CLOSED is true, show closed message
      if (registrationClosed) return true;

      // Until the API answers, show the loading or error message instead
      return !!capacity.value.schedule && !isRosterVisible(capacity.value.schedule);
    });

    // An API without a schedule only reports whether the event is open
    const isRegistrationOpen = computed(() => capacity.value.schedule?.registrationOpen ?? capacity.value.eventOpen);

    /**
     * Computed: Closed message text (same as registration page)
     */
    const closedMessage = computed(() => {
      if (registrationClosed) {
        return 'Registration is currently closed. Please review this month\'s schedule on our homepage.';
      }
      return 'Registration is currently closed.';
    });

    return {
      players,
      waitlist,
      loading,
      error,
      capacity,
      currentSort,
      hasPlayers,
      hasWaitlist,
      playerCount,
      waitlistCount,
      spotsRemaining,
      rosterLastUpdated,
      capacityLastUpdated,
      formattedEventDate,
      eventDayOfWeek,
      nextUpdateText,
      shouldShowClosedMessage,
      isRegistrationOpen,
      closedMessage,
      sortBy,
      getSortClass,
      getAriaSort,
      formatDatePST,
      fetchRoster,
      supportPhone,
      supportMethod
    };
  },
  template: `
    <div class="roster-container container_12">
      <a href="../registration/" class="back-link">← Back to Round Robin Registration</a>
      <h3>Round Robin Registered Players</h3>
      <p v-if="formattedEventDate && isRegistrationOpen && !shouldShowClosedMessage" class="event-date">For {{ eventDayOfWeek }}, {{ formattedEventDate }}</p>

      <!-- Show closed message if event is closed and today is after event date -->
      <div v-if="shouldShowClosedMessage" class="status-banner status-closed">
        <div>🔴 Registration is CLOSED</div>
        <div class="status-details">
          {{ closedMessage }}
        </div>
      </div>

      <!-- Show roster content if not showing closed message -->
      <template v-else>
        <div v-if="loading" class="loading-message">
          Loading roster...
        </div>

        <div v-else-if="error" class="error-message" role="alert">
          <p>{{ error }}</p>
          <p>If the problem persists, please contact BTTC support at {{ supportPhone }} ({{ supportMethod }})</p>
        </div>

        <div v-else-if="!hasPlayers" class="empty-message">
          <p>No players registered yet.</p>
        </div>

        <div v-else class="roster-table-container">
        <p class="player-count">
          <span class="player-count-left">
            <span v-if="!isRegistrationOpen && capacity.playerCap > 0" class="event-closed-text">{{ capacity.confirmedCount }}/{{ capacity.playerCap }} • Registration closed</span>
            <span v-else-if="!isRegistrationOpen">{{ playerCount }} player{{ playerCount !== 1 ? 's' : '' }} registered • Registration closed</span>
            <span v-else-if="capacity.isAtCapacity" class="capacity-full-text">{{ capacity.confirmedCount }}/{{ capacity.playerCap }} • Full</span>
            <span v-else-if="capacity.playerCap > 0">{{ capacity.confirmedCount }}/{{ capacity.playerCap }} • {{ spotsRemaining }} spot{{ spotsRemaining !== 1 ? 's' : '' }} remaining</span>
            <span v-else>{{ playerCount }} player{{ playerCount !== 1 ? 's' : '' }} registered</span>
            <span v-if="capacity.waitlistCount > 0"> • {{ capacity.waitlistCount }} on waitlist</span>
          </span>
          <span v-if="nextUpdateText" class="next-update">
            {{ nextUpdateText }}
          </span>
        </p>
        
        <!-- Roster Table -->
        <h4 class="roster-section-title">On the Roster</h4>
        <table class="roster-table">
          <thead>
            <tr>
              <th :class="getSortClass('registered_at')" :aria-sort="getAriaSort('registered_at')">
                <button type="button" class="sort-button" @click="sortBy('registered_at')">Registered At</button>
              </th>
              <th :class="getSortClass('full_name')" :aria-sort="getAriaSort('full_name')">
                <button type="button" class="sort-button" @click="sortBy('full_name')">Full Name</button>
              </th>
              <th :class="getSortClass('rating')" :aria-sort="getAriaSort('rating')">
                <button type="button" class="sort-button" @click="sortBy('rating')">BTTC Rating</button>
              </th>
              <th :class="getSortClass('status')" :aria-sort="getAriaSort('status')">
                <button type="button" class="sort-button" @click="sortBy('status')">Status</button>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(player, index) in players" :key="index">
              <td>{{ formatDatePST(player.registered_at) }}</td>
              <td>{{ player.full_name }}</td>
              <td>{{ player.rating }}</td>
              <td>{{ ((player.status ?? 'pending') === 'pending' ? 'pending payment' : (player.status ?? 'pending')).toUpperCase() }}</td>
            </tr>
          </tbody>
        </table>

        <!-- Waitlist Table -->
        <div v-if="hasWaitlist" class="waitlist-section">
          <h4 class="waitlist-section-title">Waitlist ({{ waitlistCount }} player{{ waitlistCount !== 1 ? 's' : '' }})</h4>
          <table class="waitlist-table">
            <thead>
              <tr>
                <th>Position</th>
                <th>Registered At</th>
                <th>Full Name</th>
                <th>BTTC Rating</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="player in waitlist" :key="player.position">
                <td class="waitlist-position">#{{ player.position }}</td>
                <td>{{ formatDatePST(player.registered_at) }}</td>
                <td>{{ player.full_name }}</td>
                <td>{{ player.rating }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        </div>
      </template>
    </div>
  `
};

// ========================================
// CREATE VUE APP
// ========================================
const app = createApp({
  components: {
    RosterApp
  },
  errorHandler: (err, instance, info) => {
    // Handle Vue component errors gracefully
    // Don't show Vue internal errors to users - they're already handled in components
  }
});

// Mount the app
app.mount('#vue-roster-app');

// Handle unhandled promise rejections (network errors, etc.)
window.addEventListener('unhandledrejection', (event) => {
  // If it's a network error, we've already handled it in our try-catch blocks
  // But this catches any edge cases
  const error = event.reason;
  if (error && (error instanceof TypeError || error?.message?.includes('fetch'))) {
    // This is likely already handled by our error handlers, so we can prevent default
    event.preventDefault();
  }
});

