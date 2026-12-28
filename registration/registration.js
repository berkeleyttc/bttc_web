// BTTC Round Robin Registration
// Utilities loaded from bttc-utils.js: getErrorMessage, getFetchOptions, handleApiResponse, validatePhone, validateToken, formatPhoneNumber, startRequest, postChange, getChangeError, readSchedule, serverNow, isRosterVisible, formatClubTime

const { createApp, ref, computed, onMounted, nextTick, watch } = Vue;


const RegistrationStatus = {
  props: {
    isOpen: Boolean,
    nextOpening: String,
    devMode: Boolean,
    registrationClosed: Boolean  // If true, registration is manually closed
  },
  template: `
    <div class="status-banner" :class="statusClass">
      <div v-if="isOpen">
        🟢 Registration is OPEN<span v-if="devMode"> (DEV MODE)</span>
      </div>
      <div v-else>
        🔴 Registration is CLOSED
      </div>
      <div class="status-details">
        <span v-if="isOpen && devMode">Developer override active</span>
        <span v-else-if="registrationClosed">Registration is currently closed. Please review this month's schedule on our homepage.</span>
        <span v-else-if="!isOpen">Next opening: {{ nextOpening }}</span>
      </div>
    </div>
  `,
  computed: {
    statusClass() {
      return this.isOpen ? 'status-open' : 'status-closed';
    }
  }
};

const CapacityBanner = {
  props: {
    capacity: Object,
    lastUpdated: Number  // Timestamp in milliseconds, optional
  },
  data: () => ({ now: Date.now() }),
  mounted() {
    // So that "Updated ... ago" keeps counting
    this.clock = setInterval(() => { this.now = Date.now(); }, 10 * 1000);
  },
  beforeUnmount() {
    clearInterval(this.clock);
  },
  methods: {
    formatLastUpdated(timestamp) {
      if (!timestamp) return '';
      
      const age = Math.max(this.now, timestamp) - timestamp;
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
    }
  },
  computed: {
    capacityClass() {
      // Event closed takes highest priority
      if (!this.capacity.eventOpen) {
        return 'capacity-closed';
      }
      return this.capacity.isAtCapacity ? 'capacity-full' : 'capacity-available';
    },
    lastUpdatedText() {
      return this.formatLastUpdated(this.lastUpdated);
    },
    waitlistCount() {
      return this.capacity.waitlistCount || 0;
    }
  },
  template: `
    <div class="capacity-banner" :class="capacityClass">
      <div v-if="!capacity.eventOpen">
        🔴 Event registrations are CLOSED
      </div>
      <div v-else-if="capacity.isAtCapacity">
        🔴 Registration is FULL
      </div>
      <div v-else>
        🟢 {{ capacity.spotsAvailable }} spots available
      </div>
      <div class="status-details">
        {{ capacity.confirmedCount }}/{{ capacity.playerCap }} spots filled
        <span v-if="waitlistCount > 0"> • {{ waitlistCount }} on waitlist</span>
        <span v-if="lastUpdatedText" class="capacity-last-updated">
          • Updated {{ lastUpdatedText }}
        </span>
      </div>
    </div>
  `
};

const PHONE_HISTORY_KEY = 'bttc_phone_history';
const MAX_HISTORY_ITEMS = 10;
const PHONE_COOKIE_KEY = 'bttc_signed_in_phone'; // Cookie key for storing signed-in phone number

const getPhoneHistory = () => {
  try {
    const history = localStorage.getItem(PHONE_HISTORY_KEY);
    return history ? JSON.parse(history) : [];
  } catch (err) {
    // localStorage unavailable or corrupted JSON, return empty array
    return [];
  }
};

const savePhoneToHistory = (phone) => {
  try {
    // Format phone for display in history using shared utility (xxx-xxx-xxxx)
    const cleaned = phone.replace(/\D/g, '');
    const formatted = formatPhoneNumber(cleaned);
    
    const history = getPhoneHistory();
    // Remove if already exists (to move to top on next lookup)
    const filtered = history.filter(p => p.replace(/\D/g, '') !== cleaned);
    // Add to beginning (most recent first)
    filtered.unshift(formatted);
    // Keep only max items (remove oldest entries)
    const trimmed = filtered.slice(0, MAX_HISTORY_ITEMS);
    localStorage.setItem(PHONE_HISTORY_KEY, JSON.stringify(trimmed));
  } catch (err) {
    // Silent fail - if localStorage is unavailable, just continue without saving history
  }
};

const PlayerLookup = {
  props: {
    registrationOpen: Boolean  // Whether registration is currently open
  },
  emits: ['player-found', 'lookup-error'],
  setup(props, { emit }) {
    // Load support contact information from ENV
    const supportPhone = typeof ENV !== 'undefined' ? ENV.SUPPORT_PHONE : '510-926-6913';
    const supportMethod = typeof ENV !== 'undefined' ? ENV.SUPPORT_METHOD : 'TEXT ONLY';
    
    // Component state
    const phoneInput = ref('');      // User's phone input (can include formatting)
    const isLookingUp = ref(false);   // Loading state during API call
    const phoneError = ref('');       // Validation/error message
    const phoneHistory = ref([]);     // Phone history from localStorage for autocomplete
    const collapsed = ref(false);     // Whether the search form is minimized/collapsed

    const filterPhoneInput = (e) => {
      // Get current value and remove any non-numeric characters, then format
      const numericOnly = e.target.value.replace(/\D/g, '');
      phoneInput.value = formatPhoneNumber(numericOnly);
    };

    const handleSubmit = async (e) => {
      e.preventDefault();
      
      // Prevent lookup if registration is closed
      if (!props.registrationOpen) {
        alert('Registration is currently closed. Please check the status banner above for when it will reopen.');
        return;
      }

      // Strip dashes before validation (user sees formatted, backend gets clean digits)
      const cleanedInput = phoneInput.value.replace(/\D/g, '');
      
      const validation = validatePhone(cleanedInput);
      if (!validation.valid) {
        phoneError.value = validation.message;  // Shown below the field
        return;
      }
      
      // Clear previous errors
      phoneError.value = '';
      const phone = validation.phone;  // Use cleaned phone number (digits only)

      // Set loading state (disables form, shows spinner)
      isLookingUp.value = true;
      
      try {
        // Make API request to search for players by phone number
        const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : 'http://0.0.0.0:8080';
        const url = `${apiUrl}/rr/search?phone=${encodeURIComponent(phone)}`;
        
        const fetchOptions = getFetchOptions();
        const response = await fetch(url, fetchOptions);
        const data = await handleApiResponse(response);
        
        // Success: Save phone to history for future autocomplete
        savePhoneToHistory(phone);
        // Refresh history list in UI
        phoneHistory.value = getPhoneHistory();
        
        // Check if players were actually found
        const playerList = Array.isArray(data) ? data : (data.players || []);
        const playersFound = data.result !== "None" && playerList.length > 0;
        
        // Save phone number to cookie for auto-sign-in on future visits
        // Only save if players were actually found (not for "Player Not Found" cases)
        if (playersFound && typeof getCookie !== 'undefined' && typeof setCookie !== 'undefined') {
          setCookie(PHONE_COOKIE_KEY, phone, 365); // Store for 1 year
        } else if (!playersFound && typeof deleteCookie !== 'undefined') {
          // If no players found, clear any existing cookie to prevent auto-sign-in with invalid phone
          deleteCookie(PHONE_COOKIE_KEY);
        }
        
        // Collapse the search form after successful lookup (whether players found or not)
        // This enables "Search Again" functionality for both success and "not found" cases
        collapsed.value = true;
        
        // Emit results to parent component
        emit('player-found', data, phone);
        
      } catch (error) {
        // Error: Convert to user-friendly message and notify parent
        const friendlyMessage = getErrorMessage(error, 'player lookup');
        emit('lookup-error', friendlyMessage);
      } finally {
        // Always reset loading state (even on error)
        isLookingUp.value = false;
      }
    };

    const toggleCollapse = () => {
      collapsed.value = !collapsed.value;
      // Clear errors when expanding to provide a fresh start
      if (!collapsed.value) {
        phoneError.value = '';
      }
    };

    onMounted(async () => {
      phoneHistory.value = getPhoneHistory();
      
      // Check for saved phone number cookie and auto-sign-in if found
      if (typeof getCookie !== 'undefined' && props.registrationOpen) {
        const savedPhone = getCookie(PHONE_COOKIE_KEY);
        if (savedPhone) {
          // Validate the saved phone number
          const validation = validatePhone(savedPhone);
          if (validation.valid) {
            // Set the phone input and automatically perform lookup
            phoneInput.value = formatPhoneNumber(validation.phone);
            
            // Perform automatic lookup
            const cleanedInput = validation.phone;
            isLookingUp.value = true;
            
            try {
              const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : 'http://0.0.0.0:8080';
              const url = `${apiUrl}/rr/search?phone=${encodeURIComponent(cleanedInput)}`;
              
              const fetchOptions = getFetchOptions();
              const response = await fetch(url, fetchOptions);
              const data = await handleApiResponse(response);
              
              // Check if players were actually found
              const playerList = Array.isArray(data) ? data : (data.players || []);
              const playersFound = data.result !== "None" && playerList.length > 0;
              
              // If no players found, clear the cookie to prevent future auto-sign-in attempts
              if (!playersFound && typeof deleteCookie !== 'undefined') {
                deleteCookie(PHONE_COOKIE_KEY);
              }
              
              // Success: Refresh history list in UI
              phoneHistory.value = getPhoneHistory();
              
              // Collapse the search form after successful lookup
              collapsed.value = true;
              
              // Emit results to parent component
              emit('player-found', data, cleanedInput);
              
            } catch (error) {
              // Keep the saved number: the server failed, not the visitor
              const friendlyMessage = getErrorMessage(error, 'auto sign-in');
              emit('lookup-error', friendlyMessage);
            } finally {
              isLookingUp.value = false;
            }
          } else {
            // Invalid phone in cookie, remove it
            if (typeof deleteCookie !== 'undefined') {
              deleteCookie(PHONE_COOKIE_KEY);
            }
          }
        }
      }
    });

    return {
      phoneInput,
      isLookingUp,
      phoneError,
      phoneHistory,
      collapsed,
      supportPhone,
      supportMethod,
      filterPhoneInput,
      handleSubmit,
      toggleCollapse
    };
  },
  template: `
    <div class="registration-content" :class="{ 'lookup-collapsed': collapsed }">
      <!-- Collapsed state: Just show a simple link -->
      <div v-if="collapsed" class="lookup-collapsed-link">
        <a 
          href="#"
          class="lookup-toggle-link"
          @click.prevent="toggleCollapse"
        >
          🔍 Search Again
        </a>
      </div>
      
      <!-- Expanded state: Show full form -->
      <div v-show="!collapsed" class="lookup-expanded-container">
        <div class="lookup-header">
          <div class="lookup-title-group">
            <h3 class="lookup-title">Sign in</h3>
            <p class="lookup-subtext">Need to create your account? <a href="../signup/">Sign up</a></p>
          </div>
        </div>
        <div class="lookup-form-container">
          <form @submit="handleSubmit" class="lookup-form">
            <div class="input-wrapper">
              <label for="phone-lookup" class="input-label">Phone Number</label>
              <div class="input-container" :class="{ 'input-error': phoneError }">
                <span class="input-prefix">+1</span>
                <input 
                  id="phone-lookup"
                  v-model="phoneInput"
                  type="tel" 
                  maxlength="12" 
                  placeholder="xxx-xxx-xxxx" 
                  class="phone-input"
                  :class="{ 'input-loading': isLookingUp, 'input-error': phoneError }"
                  inputmode="numeric"
                  pattern="[0-9-]*"
                  list="phone-history-list"
                  autocomplete="tel"
                  required 
                  aria-describedby="phone-lookup-help"
                  :aria-invalid="!!phoneError"
                  :disabled="isLookingUp"
                  @input="filterPhoneInput"
                />
                <datalist id="phone-history-list">
                  <option v-for="phone in phoneHistory" :key="phone" :value="phone">
                    {{ phone }}
                  </option>
                </datalist>
                <span v-if="isLookingUp" class="input-spinner"></span>
              </div>
              <p v-if="phoneError" id="phone-lookup-help" class="input-error-text" role="alert">{{ phoneError }}</p>
              <p v-else id="phone-lookup-help" class="input-hint">Enter your 10-digit US phone number</p>
            </div>
            <button 
              type="submit" 
              class="lookup-button"
              :class="{ 'button-loading': isLookingUp }"
              :disabled="isLookingUp"
            >
              <span v-if="!isLookingUp" class="button-text">
                Sign in
              </span>
              <span v-else class="button-text">
                <span class="button-spinner"></span>
                Looking up...
              </span>
            </button>
          </form>
        </div>
        <div class="faq-section">
        <a href="faq.html" class="faq-link">Have questions? Check out our FAQ</a>
        </div>
      </div>
    </div>
  `
};

// Shows where to pay. The Venmo handle and Zelle number are held encoded (in
// env.js) and decoded here at render time, so neither appears in any file the
// site serves. Decoding happens in a computed rather than the load-time DOM
// sweep the static pages use, because Vue renders after that sweep has run.
const PaymentInfo = {
  props: {
    // 'block' for a standalone line, 'inline' to sit inside a sentence
    variant: { type: String, default: 'block' }
  },
  setup() {
    const zelleDigits = computed(() => {
      const encoded = (typeof ENV !== 'undefined' && ENV.ZELLE_TEL_ENCODED) || '+45322720986';
      return decodeObfuscatedDigits(encoded).replace(/\D/g, '').replace(/^1/, '');
    });
    const zelleHref = computed(() => `tel:+1${zelleDigits.value}`);
    const zelleDisplay = computed(() => formatPhoneNumber(zelleDigits.value));
    const venmoHandle = computed(() => {
      return rot13((typeof ENV !== 'undefined' && ENV.VENMO_HANDLE_ROT13) || 'Ohaal-Yrr-3');
    });

    return { zelleHref, zelleDisplay, venmoHandle };
  },
  template: `
    <span v-if="variant === 'inline'">
      Zelle - <a :href="zelleHref"><strong>{{ zelleDisplay }}</strong></a> OR Venmo @<strong>{{ venmoHandle }}</strong>
    </span>
    <p v-else class="payment-identifiers">
      <span class="payment-identifier"><strong>Venmo</strong> @{{ venmoHandle }}</span>
      <span class="payment-identifier-sep">·</span>
      <span class="payment-identifier"><strong>Zelle</strong> <a :href="zelleHref">{{ zelleDisplay }}</a></span>
    </p>
  `
};

const PlayerList = {
  props: {
    players: Array,        // Array of player objects from search
    capacity: Object,      // Capacity info: { isAtCapacity, confirmedCount, playerCap, spotsAvailable, waitlistCount }
    capacityLastUpdated: Number,  // Timestamp when capacity was last fetched (optional)
    devOverride: Boolean  // If true, bypasses all day/time constraints
  },
  emits: ['register-player', 'unregister-player'],
  setup(props, { emit }) {
    const registerPlayer = (index) => {
      emit('register-player', index);
    };

    const unregisterPlayer = (index) => {
      emit('unregister-player', index);
    };

    // Computed: Whether event is effectively open (devOverride bypasses all constraints)
    const isEventOpen = computed(() => {
      return props.devOverride || props.capacity.eventOpen;
    });

    // Computed: Whether registration is effectively available (devOverride bypasses capacity)
    // Note: With waitlist feature, users can always register even when full
    const canRegister = computed(() => {
      return props.devOverride || props.capacity.eventOpen;
    });

    // Payment state, from the registration status the API returns per player.
    // Gate on status, never on is_registered: the API reports is_registered
    // true for waitlisted players too, and they are explicitly told not to pay.
    const registrationStatus = (player) => String(player.status ?? 'pending').toLowerCase();

    const isPaymentConfirmed = (player) => registrationStatus(player) === 'confirmed';

    // Missing status is treated as pending: showing payment info to someone who
    // already paid is a smaller failure than hiding it from someone who has not.
    const isPaymentPending = (player) => {
      if (player.is_on_waitlist) return false;
      const status = registrationStatus(player);
      return status !== 'confirmed' && status !== 'waitlist';
    };

    return {
      registerPlayer,
      unregisterPlayer,
      isEventOpen,
      canRegister,
      isPaymentConfirmed,
      isPaymentPending
    };
  },
  template: `
    <div v-if="players.length > 0" class="result">
      <div class="result-header">
        <p class="success" role="status">Players Found</p>
        <p class="result-subtitle">Select an action below for each player</p>
      </div>
      <capacity-banner :capacity="capacity" :last-updated="capacityLastUpdated" />
      
      <div v-for="(player, index) in players" :key="player.bttc_id || index" class="entry">
        <div class="entry-header">
          <h4 class="player-name-heading">{{ player.first_name }} {{ player.last_name }}</h4>
        </div>
        
        <!-- On Roster: is_registered === true AND is_on_waitlist === false -->
        <div v-if="player.is_registered && !player.is_on_waitlist" class="entry-content">
          <p v-if="isPaymentConfirmed(player)" class="player-registered-status">
            <span class="status-icon">✓</span>
            <span class="player-registered-label">Payment confirmed</span>
          </p>
          <div v-else-if="isPaymentPending(player)" class="player-payment-pending">
            <p class="player-pending-status">
              <span class="status-icon">⚠</span>
              <span class="player-pending-label">Registered — payment pending</span>
              <span class="pending-pill">PENDING PAYMENT</span>
            </p>
            <payment-info />
          </div>
          <p v-else class="player-registered-status">
            <span class="status-icon">✓</span>
            <span class="player-registered-label">Already registered</span>
          </p>
          <div v-if="!isEventOpen" class="unregister-form">
            <p class="registration-full-message">
              <span class="status-icon">🔒</span>
              Event registrations are currently closed
            </p>
            <p class="full-message-hint">You cannot unregister at this time. Please contact BTTC support if needed.</p>
          </div>
          <div v-else class="unregister-form">
            <button 
              type="button"
              class="confirm-btn unregister-btn" 
              @click="unregisterPlayer(index)"
              :aria-label="'Unregister: ' + player.first_name + ' ' + player.last_name"
            >
              Unregister
            </button>
            <span class="token-error" v-if="player.unregisterError">{{ player.unregisterError }}</span>
          </div>
        </div>
        
        <!-- On Waitlist: is_registered === true AND is_on_waitlist === true -->
        <div v-else-if="player.is_registered && player.is_on_waitlist" class="entry-content">
          <p class="player-waitlist-status">
            <span class="status-icon">⏳</span>
            <span class="player-waitlist-label">You're on the waitlist</span>
            <span v-if="player.waitlist_position" class="waitlist-position">Position #{{ player.waitlist_position }}</span>
          </p>
          <div v-if="!isEventOpen" class="unregister-form">
            <p class="registration-full-message">
              <span class="status-icon">🔒</span>
              Event registrations are currently closed
            </p>
            <p class="full-message-hint">You cannot unregister at this time. Please contact BTTC support if needed.</p>
          </div>
          <div v-else class="unregister-form">
            <button 
              type="button"
              class="confirm-btn unregister-btn" 
              @click="unregisterPlayer(index)"
              :aria-label="'Remove from Waitlist: ' + player.first_name + ' ' + player.last_name"
            >
              Remove from Waitlist
            </button>
            <span class="token-error" v-if="player.unregisterError">{{ player.unregisterError }}</span>
          </div>
        </div>
        
        <!-- Not Registered: is_registered === false -->
        <div v-else class="entry-content">
          <div v-if="!isEventOpen" class="register-form full-message">
            <p class="registration-full-message">
              <span class="status-icon">🔒</span>
              Event registrations are currently closed
            </p>
            <p class="full-message-hint">Please check back later or contact BTTC support for more information.</p>
          </div>
          <div v-else class="register-form">
            <button 
              type="button"
              class="confirm-btn" 
              @click="registerPlayer(index)"
              :aria-label="(capacity.isAtCapacity ? 'Join Waitlist: ' : 'Register: ') + player.first_name + ' ' + player.last_name"
            >
              {{ capacity.isAtCapacity ? 'Join Waitlist' : 'Register' }}
            </button>
            <span class="token-error" v-if="player.registerError">{{ player.registerError }}</span>
          </div>
        </div>
      </div>
    </div>
  `,
  components: {
    CapacityBanner,
    PaymentInfo
  }
};

const RegistrationDialog = {
  props: {
    show: Boolean,    // Controls dialog visibility
    player: Object,   // Player object being registered
    capacity: Object, // Capacity info to determine if full
    successMessage: String,  // Success message to display inline
    errorMessage: String,    // Error message to display inline
    registeredStatus: String, // Status of the new registration. Only pending players are asked to pay
    submitting: Boolean      // True while the registration is being sent
  },
  emits: ['close', 'confirm'],
  setup(props, { emit }) {
    // Waiver configuration - update filename here when waiver version changes
    const WAIVER_VERSION = 'liability_waiver_2025-11-03-v1';
    const WAIVER_FILE = `../${WAIVER_VERSION}.html`;
    
    // Get support phone from ENV
    const supportPhone = typeof ENV !== 'undefined' ? ENV.SUPPORT_PHONE : '510-926-6913';
    
    // Form state
    const paymentMethod = ref('zelle_venmo');  // Zelle/Venmo only
    const comments = ref('');         // Optional comments
    const waiverAccepted = ref(false); // Waiver acceptance checkbox
    const validationError = ref('');  // Inline validation errors

    // Once registered, the title follows the player's own status: whoever takes the
    // last spot fills the event, but is not on the waitlist
    const title = computed(() => {
      const waitlist = props.successMessage ? props.registeredStatus === 'waitlist' : props.capacity?.isAtCapacity;
      return waitlist ? 'Join Waitlist' : 'Complete Registration';
    });

    // Prevent background scroll handler - only block scroll outside dialog
    const preventScroll = (e) => {
      // Allow scrolling inside the dialog box
      if (e.target.closest('.dialog-box')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };

    const handleConfirm = () => {
      // Clear previous validation errors
      validationError.value = '';

      // Waiver acceptance is required
      if (!waiverAccepted.value) {
        validationError.value = 'You must accept the liability waiver to register.';
        return;
      }

      // Emit confirm event with form data (payment method is always zelle_venmo)
      const data = {
        paymentMethod: paymentMethod.value,
        comments: comments.value,
        waiverAccepted: waiverAccepted.value,
        waiverVersion: WAIVER_VERSION
      };
      emit('confirm', data);
    };

    const handleClose = () => {
      if (props.submitting) return;  // Wait for the result
      paymentMethod.value = 'zelle_venmo';
      comments.value = '';
      waiverAccepted.value = false;
      validationError.value = '';
      emit('close');
    };

    // Watch for dialog opening and reset all form fields
    watch(() => props.show, (newValue) => {
      if (newValue) {
        // Reset all form fields when dialog opens
        paymentMethod.value = 'zelle_venmo';
        comments.value = '';
        waiverAccepted.value = false;
        validationError.value = '';
        // Lock body scroll when dialog opens
        document.body.style.overflow = 'hidden';
        // Prevent wheel and touch events on body
        document.body.addEventListener('wheel', preventScroll, { passive: false });
        document.body.addEventListener('touchmove', preventScroll, { passive: false });
      } else {
        // Unlock body scroll when dialog closes
        document.body.style.overflow = '';
        // Remove event listeners
        document.body.removeEventListener('wheel', preventScroll);
        document.body.removeEventListener('touchmove', preventScroll);
      }
    });

    return {
      title,
      paymentMethod,
      comments,
      waiverAccepted,
      validationError,
      WAIVER_FILE,
      supportPhone,
      handleConfirm,
      handleClose
    };
  },
  template: `
    <dialog v-if="show" v-modal class="dialog-overlay" aria-labelledby="registration-dialog-title" @click="handleClose" @keydown.esc.prevent="handleClose" @cancel.prevent="handleClose">
      <div class="dialog-box" @click.stop>
        <div id="registration-dialog-title" class="dialog-title" role="heading" aria-level="2" tabindex="-1" autofocus>{{ title }}</div>

        <!-- Success Message -->
        <div v-if="successMessage" class="dialog-message dialog-message-success" role="status">
          <span class="message-icon">✓</span>
          <div class="message-text">
            <div>{{ successMessage }}</div>
            <div class="success-next-steps">
              Please confirm your name appears in the "Round Robin Registered Players" list.
            </div>
            <div v-if="registeredStatus === 'confirmed'" class="success-payment">Your spot is confirmed. No payment is needed.</div>
            <div v-else-if="registeredStatus === 'pending'" class="success-payment">
              <span class="success-payment-label">Pay now to confirm your spot:</span>
              <payment-info />
            </div>
          </div>
        </div>

        <!-- Show form only if no success message -->
        <div v-if="!successMessage">
          <div class="payment-options">
            <div class="payment-grid">
              <div class="payment-card">
                <h4 class="payment-card-title">Pricing</h4>
                <ul class="pricing-list">
                  <li><span class="price-tag">$8</span> Adults (17+)</li>
                  <li><span class="price-tag">$5</span> Juniors (16 and under) and seniors (60+)</li>
                  <li><span class="price-tag">Free</span> BTTC or USATT rating over 2150</li>
                </ul>
<!--                <p class="payment-note payment-methods-note">
                  <strong>Available Payment Options:</strong> Venmo or Zelle
                </p>-->
              </div>

              <div class="payment-card">
                <h4 class="payment-card-title">Payment instructions</h4>
                <ul class="payment-instructions">
                  <li>Make a payment to <payment-info variant="inline" /></li>
                  <li>Include your <strong>full name</strong> as registered with BTTC with payment</li>
                  <li>Text a payment screenshot to <strong>{{ supportPhone }}</strong> for faster confirmation</li>
                  <li>Check your status on the registered players page</li>
                </ul>
              </div>

              <div class="payment-card payment-card-warning">
                <p class="payment-note">
                  Status stays <strong>PENDING PAYMENT</strong> until BTTC confirms your payment. Your spot is guaranteed only when it shows <strong>CONFIRMED</strong>.
                  <br>
                  <br>
                  If you’re on the <strong>WAITLIST</strong>, do not pay. If you're moved to the roster, BTTC support will contact you for payment.
                </p>
              </div>
            </div>
          </div>

          <div class="comments-section">
            <label for="registration-comments">Comments (optional):</label>
            <textarea 
              id="registration-comments"
              v-model="comments"
              placeholder="Enter any comments or special requests. Let us know if you are arriving late..."
            ></textarea>
          </div>

          <div class="waiver-section">
            <div class="waiver-checkbox">
              <input 
                type="checkbox" 
                id="waiverAccept" 
                v-model="waiverAccepted"
              />
              <label for="waiverAccept">
                I have read and agree to the 
                <a :href="WAIVER_FILE" target="_blank" rel="noopener noreferrer" @click.stop>liability waiver</a>
              </label>
            </div>
            <p class="waiver-note">* Required. If you are a minor, please have your parent/guardian review this.</p>
          </div>
        </div>

        <!-- Error Message: beside the buttons, because this dialog can be taller than the screen -->
        <div v-if="errorMessage" class="dialog-message dialog-message-error" role="alert">
          <span class="message-icon">✗</span>
          <span class="message-text">{{ errorMessage }}</span>
        </div>

        <!-- Validation Error -->
        <div v-if="validationError" class="dialog-message dialog-message-error" role="alert">
          <span class="message-icon">⚠</span>
          <span class="message-text">{{ validationError }}</span>
        </div>

        <div class="dialog-buttons">
          <button v-if="!successMessage" type="button" class="dialog-btn dialog-btn-cancel" :disabled="submitting" @click="handleClose">Cancel</button>
          <button 
            v-if="!successMessage"
            type="button" 
            class="dialog-btn dialog-btn-ok" 
            :disabled="!waiverAccepted || submitting"
            :class="{ 'dialog-btn-disabled': !waiverAccepted || submitting }"
            @click.stop="handleConfirm"
          >
            {{ submitting ? 'Sending...' : capacity && capacity.isAtCapacity ? 'Join Waitlist' : 'Register' }}
          </button>
          <button v-if="successMessage" type="button" class="dialog-btn dialog-btn-ok" @click="handleClose">Close</button>
        </div>
      </div>
    </dialog>
  `,
  components: {
    PaymentInfo
  }
};

const UnregistrationDialog = {
  props: {
    show: Boolean,    // Controls dialog visibility
    player: Object,   // Player object being unregistered
    successMessage: String,  // Success message to display inline
    errorMessage: String,    // Error message to display inline
    submitting: Boolean      // True while the unregistration is being sent
  },
  emits: ['close', 'confirm'],
  setup(props, { emit }) {
    // Form state
    const comments = ref('');  // Optional reason for unregistering

    // Prevent background scroll handler - only block scroll outside dialog
    const preventScroll = (e) => {
      // Allow scrolling inside the dialog box
      if (e.target.closest('.dialog-box')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };

    const handleConfirm = () => {
      emit('confirm', {
        comments: comments.value
      });
    };

    const handleClose = () => {
      if (props.submitting) return;  // Wait for the result
      comments.value = '';
      emit('close');
    };

    // Watch for dialog opening and reset form fields
    watch(() => props.show, (newValue) => {
      if (newValue) {
        comments.value = '';
        // Lock body scroll when dialog opens
        document.body.style.overflow = 'hidden';
        // Prevent wheel and touch events on body
        document.body.addEventListener('wheel', preventScroll, { passive: false });
        document.body.addEventListener('touchmove', preventScroll, { passive: false });
      } else {
        // Unlock body scroll when dialog closes
        document.body.style.overflow = '';
        // Remove event listeners
        document.body.removeEventListener('wheel', preventScroll);
        document.body.removeEventListener('touchmove', preventScroll);
      }
    });

    return {
      comments,
      handleConfirm,
      handleClose
    };
  },
  template: `
    <dialog v-if="show" v-modal class="dialog-overlay" aria-labelledby="unregistration-dialog-title" @click="handleClose" @keydown.esc.prevent="handleClose" @cancel.prevent="handleClose">
      <div class="dialog-box" @click.stop>
        <div id="unregistration-dialog-title" class="dialog-title" role="heading" aria-level="2" tabindex="-1" autofocus>Confirm Unregistration</div>

        <!-- Success Message -->
        <div v-if="successMessage" class="dialog-message dialog-message-success" role="status">
          <span class="message-icon">✓</span>
          <span class="message-text">{{ successMessage }}</span>
        </div>

        <!-- Show form only if no success message -->
        <div v-if="!successMessage">
          <div class="comments-section">
            <label for="unregistration-comments">Reason for unregistering (optional):</label>
            <textarea 
              id="unregistration-comments"
              v-model="comments"
              placeholder="Please let us know why you're unregistering..."
            ></textarea>
          </div>
        </div>

        <!-- Error Message -->
        <div v-if="errorMessage" class="dialog-message dialog-message-error" role="alert">
          <span class="message-icon">✗</span>
          <span class="message-text">{{ errorMessage }}</span>
        </div>

        <div class="dialog-buttons">
          <button v-if="!successMessage" class="dialog-btn dialog-btn-cancel" :disabled="submitting" @click="handleClose">Cancel</button>
          <button v-if="!successMessage" type="button" class="dialog-btn dialog-btn-ok" :disabled="submitting" :class="{ 'dialog-btn-disabled': submitting }" @click="handleConfirm">{{ submitting ? 'Sending...' : 'Unregister' }}</button>
          <button v-if="successMessage" type="button" class="dialog-btn dialog-btn-ok" @click="handleClose">Close</button>
        </div>
      </div>
    </dialog>
  `
};

const RegistrationApp = {
  components: {
    RegistrationStatus,     // Status banner (open/closed)
    PlayerLookup,          // Phone input and lookup
    PlayerList,            // Player list with actions
    RegistrationDialog,    // Registration confirmation modal
    UnregistrationDialog   // Unregistration confirmation modal
  },
  setup() {
    // Load configuration constants from ENV (or use defaults)
    const devOverride = typeof ENV !== 'undefined' ? (ENV.DEV_OVERRIDE ?? false) : false;
    const registrationClosed = typeof ENV !== 'undefined' ? (ENV.REGISTRATION_CLOSED ?? false) : false;
    console.log('DEV_OVERRIDE mode:', devOverride ? 'ENABLED' : 'DISABLED');
    console.log('REGISTRATION_CLOSED mode:', registrationClosed ? 'ENABLED' : 'DISABLED');
    
    // Usual opening time, to announce the next opening before its event exists.
    // Whether registration is open comes from the API.
    const openingDay = typeof ENV !== 'undefined' ? ENV.REGISTRATION_OPENING_DAY : 4;  // Thursday = 4
    const openingHour = typeof ENV !== 'undefined' ? ENV.REGISTRATION_OPENING_HOUR : 21;  // 21:00 (9 PM)
    const openingMinute = typeof ENV !== 'undefined' ? ENV.REGISTRATION_OPENING_MINUTE : 0;
    
    const timezone = typeof ENV !== 'undefined' ? ENV.TIMEZONE : 'America/Los_Angeles';
    const defaultPlayerCap = typeof ENV !== 'undefined' ? ENV.DEFAULT_PLAYER_CAP : 64;
    const fallbackPlayerCap = typeof ENV !== 'undefined' ? ENV.FALLBACK_PLAYER_CAP : 65;
    const supportPhone = typeof ENV !== 'undefined' ? ENV.SUPPORT_PHONE : '510-926-6913';
    const supportMethod = typeof ENV !== 'undefined' ? ENV.SUPPORT_METHOD : 'TEXT ONLY';
    
    // Application state
    const players = ref([]);                    // Players found by phone number
    const signedInPhone = ref('');              // Phone number those players were found with
    const schedule = ref(null);                 // Registration hours from the API (see readSchedule)
    const statusError = ref('');                // Why the registration status could not be loaded
    const isLoadingStatus = ref(false);         // True while asking the API for the status
    const STATUS_REFRESH = 5 * 60 * 1000;       // Longest time between status checks
    const STATUS_RETRY = 15 * 1000;             // Time to the next check after one failed
    let statusTimer = null;
    let statusRequest = null;                   // The check that is running (see startRequest)
    const registrationOpen = computed(() => {   // Priority: DEV_OVERRIDE > REGISTRATION_CLOSED > the API
      if (devOverride) return true;
      return !registrationClosed && !!schedule.value?.registrationOpen;
    });
    const capacity = ref({
      isAtCapacity: false,                       // Whether event is at capacity
      confirmedCount: 0,                        // Number of confirmed registrations
      playerCap: fallbackPlayerCap,             // Maximum capacity
      spotsAvailable: 0,                        // Available spots
      waitlistCount: 0,                         // Number of people on waitlist
      eventOpen: true,                          // Whether event is accepting registrations
      eventDate: null,                          // Event date (ISO format YYYY-MM-DD)
      eventType: null                           // Event type (e.g., "rr", "tournament", "group_training")
    });
    const capacityLastUpdated = ref(null);       // Timestamp when capacity was last fetched
    const showRegistrationDialog = ref(false);    // Controls registration dialog visibility
    const showUnregistrationDialog = ref(false); // Controls unregistration dialog visibility
    const currentRegistrationData = ref(null);  // Player being registered (for dialog)
    const currentUnregistrationData = ref(null); // Player being unregistered (for dialog)
    const registrationSuccessMessage = ref('');  // Success message for registration dialog
    const registrationSuccessStatus = ref('');   // Status the API gave that registration: pending, confirmed or waitlist
    const isSubmitting = ref(false);             // True while a registration or unregistration is being sent
    const registrationErrorMessage = ref('');    // Error message for registration dialog
    const unregistrationSuccessMessage = ref(''); // Success message for unregistration dialog
    const unregistrationErrorMessage = ref('');   // Error message for unregistration dialog
    const error = ref('');                      // Error message to display
    const playerNotFound = ref(false);          // True when the lookup worked, but no player has that number

    // Computed properties
    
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
    
    // DEV_OVERRIDE shows the roster link at any time, and REGISTRATION_CLOSED hides it
    const showRosterSection = computed(() => {
      if (devOverride) return true;
      return !registrationClosed && isRosterVisible(schedule.value);
    });
    
    /**
     * Returns the short timezone abbreviation (PST/PDT) for the configured
     * timezone on the given date, so copy never hardcodes the wrong one.
     *
     * wallClockDate holds club-local wall-clock time expressed in the browser's
     * own zone (it was derived from pstNow), so shift it back to the real
     * instant first. Reading the abbreviation off the current instant instead
     * would report the wrong one for up to a week either side of a DST change.
     */
    const timezoneAbbreviation = (wallClockDate) => {
      const offset = new Date(wallClockDate.toLocaleString("en-US", {timeZone: timezone})).getTime() - wallClockDate.getTime();
      const instant = new Date(wallClockDate.getTime() - offset);
      return instant.toLocaleTimeString("en-US", {
        timeZone: timezone,
        timeZoneName: 'short'
      }).split(' ').pop();
    };

    // Next opening: from the API while its event is still ahead, else the usual weekly time
    const nextOpening = computed(() => {
      let now = new Date(serverNow(schedule.value));
      if (schedule.value?.opensAt > now) {
        if (schedule.value.eventOpen) return formatClubTime(schedule.value.opensAt);
        now = new Date(schedule.value.closesAt);  // Called off: the usual time after that event
      }
      const pstNow = new Date(now.toLocaleString("en-US", {timeZone: timezone}));
      const dayOfWeek = pstNow.getDay();
      const hours = pstNow.getHours();
      const minutes = pstNow.getMinutes();

      const isOpeningDay = dayOfWeek === openingDay;
      const isPastOpeningTime = hours > openingHour || (hours === openingHour && minutes >= openingMinute);

      let daysUntil;
      if (isOpeningDay && !isPastOpeningTime) {
        daysUntil = 0; // Opens later today
      } else if (isOpeningDay && isPastOpeningTime) {
        daysUntil = 7; // Already opened today, next is next week
      } else if (dayOfWeek < openingDay) {
        daysUntil = openingDay - dayOfWeek; // Earlier in the week
      } else {
        daysUntil = 7 - (dayOfWeek - openingDay); // Later in the week, wrap to next
      }

      const nextOpeningDate = new Date(pstNow);
      nextOpeningDate.setDate(nextOpeningDate.getDate() + daysUntil);
      nextOpeningDate.setHours(openingHour, openingMinute, 0, 0);

      // nextOpeningDate already holds club-local wall-clock time (it was
      // derived from pstNow), so passing timeZone here would double-convert.
      const formatted = nextOpeningDate.toLocaleString("en-US", {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      });
      return `${formatted} ${timezoneAbbreviation(nextOpeningDate)}`;
    });

    // Methods
    // NOTE: Capacity is now included in all API responses (search, register, unregister)
    // No need for separate /rr/capacity calls anymore

    /**
     * Helper function to update capacity state from API response
     */
    const updateCapacityFromResponse = (capacityData) => {
      if (!capacityData) return;
      
      const updatedCapacity = {
        isAtCapacity: !!capacityData.roster_full,
        confirmedCount: Number(capacityData.confirmed_count || 0),
        playerCap: Number(capacityData.player_cap || defaultPlayerCap),
        spotsAvailable: Number(capacityData.spots_available || 0),
        waitlistCount: Number(capacityData.waitlist_count || 0),
        eventOpen: !!capacityData.event_open,
        eventDate: capacityData.event_date || null,
        eventType: capacityData.event_type || null
      };
      
      capacity.value = updatedCapacity;
      schedule.value = readSchedule(capacityData);
      capacityLastUpdated.value = Date.now();
      
      // Clear any previous capacity errors on success
      if (error.value && error.value.includes('capacity')) {
        error.value = '';
      }
    };

    // Checks again when registration opens or closes, by the API's clock, so the
    // page changes without a reload. In between, notices new events and changes.
    const scheduleStatusCheck = () => {
      clearTimeout(statusTimer);
      statusTimer = setTimeout(loadStatus, statusError.value ? STATUS_RETRY : timeToNextCheck(schedule.value, STATUS_REFRESH));
    };

    /**
     * Asks the API whether registration is open, and for the event date and capacity.
     * Replaces a check that is still running: it may be stuck.
     */
    const loadStatus = async () => {
      statusRequest?.cancel();
      const request = statusRequest = startRequest();
      isLoadingStatus.value = true;
      try {
        const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : 'http://0.0.0.0:8080';
        const response = await fetch(`${apiUrl}/rr/capacity`, getFetchOptions({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
          signal: request.signal
        }));
        const capacityData = await handleApiResponse(response);
        if (request !== statusRequest) return;
        updateCapacityFromResponse(capacityData);
        statusError.value = '';
      } catch (err) {
        if (request !== statusRequest) return;
        if (err.response?.status === 404) {
          // No event has been created yet
          schedule.value = readSchedule({});
          statusError.value = '';
        } else {
          statusError.value = getErrorMessage(err, 'checking the registration status');
        }
      } finally {
        request.done();
        if (request === statusRequest) {
          isLoadingStatus.value = false;
          scheduleStatusCheck();
        }
      }
    };

    const handlePlayerFound = (data, phone) => {
      signedInPhone.value = phone;
      playerNotFound.value = false;
      // New API response structure: { players: [], capacity: {} }
      const playerList = Array.isArray(data) ? data : (data.players || []);
      
      if (data.result === "None" || playerList.length === 0) {
        error.value = 'No player found for this phone number.';
        playerNotFound.value = true;
        players.value = [];
        return;
      }

      error.value = '';
      players.value = playerList.map(player => ({
        ...player,
        is_on_waitlist: player.is_on_waitlist || false,
        waitlist_position: player.waitlist_position || null,
        registerError: '',
        unregisterError: ''
      }));
      
      // Extract capacity from search response (new API always includes capacity)
      if (data.capacity) {
        updateCapacityFromResponse(data.capacity);
      } else {
        // If capacity not included (should not happen with new API), show error
        error.value = 'Capacity information is missing from the response. Please refresh and try again.';
      }
    };

    const handleLookupError = (errorMessage) => {
      playerNotFound.value = false;
      error.value = errorMessage;
      players.value = [];
    };


    const handleRegisterPlayer = (index) => {
      if (!registrationOpen.value) {
        alert('Registration is currently closed.');
        return;
      }

      // DEV_OVERRIDE bypasses all event constraints
      if (!devOverride && !capacity.value.eventOpen) {
        alert('This event is not currently accepting registrations. Please check back later or contact support.');
        return;
      }

      // Note: No longer checking capacity.isAtCapacity - users can join waitlist when full

      const player = players.value[index];
      
      // Clear any previous errors
      player.registerError = '';

      // Clear dialog messages from previous interactions
      registrationSuccessMessage.value = '';
      registrationSuccessStatus.value = '';
      registrationErrorMessage.value = '';

      currentRegistrationData.value = { player, index };
      showRegistrationDialog.value = true;
    };

    const handleUnregisterPlayer = (index) => {
      // DEV_OVERRIDE bypasses all event constraints
      if (!devOverride && !capacity.value.eventOpen) {
        alert('This event is not currently accepting changes. Please check back later or contact support.');
        return;
      }

      const player = players.value[index];
      
      // Clear any previous errors
      player.unregisterError = '';

      // Clear dialog messages from previous interactions
      unregistrationSuccessMessage.value = '';
      unregistrationErrorMessage.value = '';

      currentUnregistrationData.value = { player, index };
      showUnregistrationDialog.value = true;
    };

    const closeDialogs = async () => {
      const { index } = (showRegistrationDialog.value ? currentRegistrationData : currentUnregistrationData).value;
      showRegistrationDialog.value = false;
      showUnregistrationDialog.value = false;
      await nextTick();
      // The button that opened the dialog may have been replaced by its opposite
      document.querySelectorAll('.entry')[index]?.querySelector('button')?.focus();
    };

    /**
     * Asks the API for a player's current status, after a registration or unregistration
     * failed: it may have gone through, or have been done before in another tab.
     * Returns the player, or null if that can't be told.
     */
    const refreshPlayer = async (player, index) => {
      const request = startRequest();
      try {
        const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : 'http://0.0.0.0:8080';
        const response = await fetch(`${apiUrl}/rr/search?phone=${encodeURIComponent(signedInPhone.value)}`, getFetchOptions({ signal: request.signal }));
        const data = await handleApiResponse(response);
        const current = data.players.find((p) => p.internal_user_id === player.internal_user_id);
        if (typeof current?.is_registered !== 'boolean') return null;
        const { is_registered, is_on_waitlist, waitlist_position, status } = current;
        Object.assign(players.value[index], { is_registered, is_on_waitlist, waitlist_position, status });
        updateCapacityFromResponse(data.capacity);
        return current;
      } catch {
        return null;  // the caller already has an error to show
      } finally {
        request.done();
      }
    };

    const confirmRegistration = async (data) => {
      if (isSubmitting.value) return;  // A second click must not send a second request
      if (!currentRegistrationData.value) {
        registrationErrorMessage.value = 'Error: No player data found. Please close this dialog and try looking up your player again.';
        return;
      }
      
      const { player, index } = currentRegistrationData.value;
      
      // Clear any previous messages
      registrationSuccessMessage.value = '';
      registrationSuccessStatus.value = '';
      registrationErrorMessage.value = '';
      
      let failure = '';
      isSubmitting.value = true;
      try {
        const payload = {
          bttc_id: player.bttc_id,
          internal_user_id: parseInt(player.internal_user_id),
          first_name: player.first_name,
          last_name: player.last_name,
          phone_number: signedInPhone.value,  // The API checks this against the account
          payment_method: data.paymentMethod,
          comments: data.comments,
          waiver_accepted: data.waiverAccepted,  // The API requires and records both
          waiver_version: data.waiverVersion
        };

        const result = await postChange('/rr/register', payload);

        if (result.success) {
          // Check if player was added to waitlist
          const onWaitlist = result.on_waitlist || false;
          const waitlistPosition = result.waitlist_position || null;
          // Without a status, assume it is unpaid: showing how to pay to someone who
          // needn't is a smaller failure than hiding it from someone who must
          const status = onWaitlist ? 'waitlist' : (result.status || 'pending');
          registrationSuccessStatus.value = status;
          
          if (onWaitlist) {
            // Player added to waitlist
            const positionText = waitlistPosition ? ` Position #${waitlistPosition}` : '';
            registrationSuccessMessage.value = `You're on the waitlist!${positionText}`;
          } else {
            // Player registered normally
            registrationSuccessMessage.value = result.message || 'Registration completed successfully!';
          }
          
          // Update local state
          if (players.value[index]) {
            if (onWaitlist) {
              // On waitlist: is_registered = true, is_on_waitlist = true
              players.value[index].is_registered = true;
              players.value[index].is_on_waitlist = true;
              players.value[index].waitlist_position = waitlistPosition;
            } else {
              // On roster: is_registered = true, is_on_waitlist = false
              players.value[index].is_registered = true;
              players.value[index].is_on_waitlist = false;
              players.value[index].waitlist_position = null;
            }
            players.value[index].status = status;
            // Clear any error fields
            players.value[index].registerError = '';
            players.value[index].unregisterError = '';
          }
          
          // Extract capacity from registration response (new API always includes capacity)
          if (result.capacity) {
            updateCapacityFromResponse(result.capacity);
          }
          
          error.value = '';
          // Don't close the dialog - let user see success message and click Close button
        } else {
          failure = result.message || 'Registration failed. Please try again.';
        }
      } catch (err) {
        failure = getChangeError(err, 'registration', 'look yourself up again');
      }

      if (failure) {
        const current = await refreshPlayer(player, index);
        if (current?.is_registered) {
          const name = `${player.first_name} ${player.last_name}`;
          registrationSuccessStatus.value = current.is_on_waitlist ? 'waitlist' : (current.status || 'pending');
          registrationSuccessMessage.value = current.is_on_waitlist
            ? `${name} is on the waitlist.${current.waitlist_position ? ` Position #${current.waitlist_position}` : ''}`
            : `${name} is registered.`;
        } else {
          registrationErrorMessage.value = failure;
        }
      }
      isSubmitting.value = false;
    };

    const confirmUnregistration = async (data) => {
      if (isSubmitting.value) return;  // A second click must not send a second request
      if (!currentUnregistrationData.value) {
        unregistrationErrorMessage.value = 'Error: No player data found. Please close this dialog and try looking up your player again.';
        return;
      }
      
      const { player, index } = currentUnregistrationData.value;
      
      // Clear any previous messages
      unregistrationSuccessMessage.value = '';
      unregistrationErrorMessage.value = '';
      
      let failure = '';
      isSubmitting.value = true;
      try {
        const payload = {
          bttc_id: player.bttc_id,
          internal_user_id: parseInt(player.internal_user_id),
          first_name: player.first_name,
          last_name: player.last_name,
          phone_number: signedInPhone.value,  // The API checks this against the account
          comments: data.comments
        };

        const result = await postChange('/rr/unregister', payload);

        if (result.success) {
          // Set success message instead of alert
          unregistrationSuccessMessage.value = result.message || 'Unregistration completed successfully!';
          
          // Update local state - player is no longer registered (not on roster or waitlist)
          if (players.value[index]) {
            players.value[index].is_registered = false;
            players.value[index].is_on_waitlist = false;
            players.value[index].waitlist_position = null;
            players.value[index].status = null;
            // Clear any error fields
            players.value[index].registerError = '';
            players.value[index].unregisterError = '';
          }
          
          // Extract capacity from unregistration response (new API always includes capacity)
          if (result.capacity) {
            updateCapacityFromResponse(result.capacity);
          }
          
          // Don't close the dialog - let user see success message and click Close button
        } else {
          failure = result.message || 'Unregistration failed. Please try again.';
        }
      } catch (err) {
        failure = getChangeError(err, 'unregistration', 'look yourself up again');
      }

      if (failure) {
        const current = await refreshPlayer(player, index);
        if (current && !current.is_registered) {
          unregistrationSuccessMessage.value = `${player.first_name} ${player.last_name} is not registered.`;
        } else {
          unregistrationErrorMessage.value = failure;
        }
      }
      isSubmitting.value = false;
    };

    // Lifecycle
    onMounted(() => {
      loadStatus();
      // Timers stop while a phone sleeps or the tab is in the background
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') loadStatus();
      });
    });

    return {
      players,
      registrationOpen,
      capacity,
      capacityLastUpdated,
      showRegistrationDialog,
      showUnregistrationDialog,
      currentRegistrationData,
      currentUnregistrationData,
      registrationSuccessMessage,
      registrationSuccessStatus,
      isSubmitting,
      schedule,
      statusError,
      isLoadingStatus,
      loadStatus,
      registrationErrorMessage,
      unregistrationSuccessMessage,
      unregistrationErrorMessage,
      error,
      playerNotFound,
      devOverride,
      registrationClosed,
      nextOpening,
      formattedEventDate,
      eventDayOfWeek,
      showRosterSection,
      handlePlayerFound,
      handleLookupError,
      handleRegisterPlayer,
      handleUnregisterPlayer,
      closeDialogs,
      confirmRegistration,
      confirmUnregistration,
      supportPhone,
      supportMethod
    };
  },
  template: `
    <div class="container">
      <div v-if="showRosterSection" class="roster-section">
        <a href="../roster/" class="roster-link-button">
          <span class="roster-text">View Players Registered for Round Robin</span>
          <span class="roster-subtext">See current RR registrations</span>
        </a>
      </div>

      <div class="page-header">
        <h2>Round Robin Registration</h2>
        <p v-if="registrationOpen && formattedEventDate" class="event-date">for {{ eventDayOfWeek }}, {{ formattedEventDate }}</p>
      </div>

      <div v-if="!registrationOpen && !registrationClosed && statusError" class="error-section">
        <div class="error-content">
          <h3 class="error-title">Registration is unavailable right now</h3>
          <p class="error-subtitle">{{ statusError }}</p>
          <div class="error-actions">
            <button type="button" class="lookup-button" :disabled="isLoadingStatus" @click="loadStatus">{{ isLoadingStatus ? 'Checking...' : 'Try again' }}</button>
          </div>
        </div>
      </div>

      <p v-else-if="!registrationOpen && !registrationClosed && !schedule" class="status-loading">Checking whether registration is open...</p>

      <registration-status 
        v-else-if="!registrationOpen"
        :is-open="registrationOpen"
        :next-opening="nextOpening"
        :dev-mode="devOverride"
        :registration-closed="registrationClosed"
      />

      <player-lookup 
        v-if="registrationOpen"
        :registration-open="registrationOpen"
        @player-found="handlePlayerFound"
        @lookup-error="handleLookupError"
      />

      <div v-if="registrationOpen && error" class="error-section" role="alert">
        <div class="error-content">
          <h3 class="error-title">{{ playerNotFound ? 'Player Not Found' : 'Something went wrong' }}</h3>
          <p v-if="playerNotFound" class="error-subtitle">
            If your account is already activated, confirm entered phone number and try again.
          </p>
          <p v-else class="error-subtitle">{{ error }}</p>
          
          <div v-if="playerNotFound" class="error-actions">
            <a href="../signup/" class="signup-button">
              <span class="signup-button-text">Activate Account (All Players)</span>
              <span class="signup-button-subtext">Activate your online player account</span>
            </a>
          </div>
          
          <div class="error-support">
            <p class="support-text">
              Need help or new to Friday Night League? Contact BTTC support.
            </p>
            <p class="support-contact">
              {{ supportPhone }} 
              <span class="support-method">({{ supportMethod }})</span>
            </p>
            <div class="error-faq-link">
              <a href="faq.html" class="faq-link">View FAQ for common questions</a>
            </div>
          </div>
        </div>
      </div>

      <player-list 
        v-if="registrationOpen && (!error || !error.includes('capacity'))"
        :players="players"
        :capacity="capacity"
        :capacity-last-updated="capacityLastUpdated"
        :dev-override="devOverride"
        @register-player="handleRegisterPlayer"
        @unregister-player="handleUnregisterPlayer"
      />

      <div v-if="registrationOpen && players.length > 0 && (!error || !error.includes('capacity'))" class="signup-section">
        <a href="../signup/" class="signup-button">
          <span class="signup-button-text">Activate Another Player</span>
          <span class="signup-button-subtext">Activate another player online account</span>
        </a>
      </div>

      <registration-dialog 
        :show="showRegistrationDialog"
        :player="currentRegistrationData?.player"
        :capacity="capacity"
        :success-message="registrationSuccessMessage"
        :error-message="registrationErrorMessage"
        :registered-status="registrationSuccessStatus"
        :submitting="isSubmitting"
        @close="closeDialogs"
        @confirm="confirmRegistration"
      />

      <unregistration-dialog 
        :show="showUnregistrationDialog"
        :player="currentUnregistrationData?.player"
        :success-message="unregistrationSuccessMessage"
        :error-message="unregistrationErrorMessage"
        :submitting="isSubmitting"
        @close="closeDialogs"
        @confirm="confirmUnregistration"
      />
    </div>
  `
};

const app = createApp({
  components: {
    RegistrationApp
  },
  errorHandler: (err, instance, info) => {
    // Handle Vue component errors gracefully
    // Don't show Vue internal errors to users - they're already handled in components
  }
});

app.directive('modal', modalDirective);

// Mount the app
app.mount('#vue-registration-app');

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
