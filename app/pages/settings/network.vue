<script setup lang="ts">
import { mdiCast, mdiRefresh, mdiStop } from '@mdi/js'

const settings = useSettingsStore()
const downloads = useDownloadsStore()
const television = useTelevisionStore()

/**
 * Casting is two unrelated switches that happen to share a screen: whether this
 * device *answers* other devices, and whether it is *serving* a film to one
 * right now. The first is a setting; the second is a state the player put it
 * in, and this is where it can be put back — the phone that cast is usually in
 * a pocket by then.
 */
const address = ref('')
const sharing = ref(false)

onMounted(async () => {
  address.value = await castAddress()
  sharing.value = await sharingEngine()
})

/**
 * Turning either casting switch on has to leave a code behind: a device asking
 * for one it hasn't got answers nothing at all (see plugins/cast.client.ts).
 * Minted here rather than whenever the box is empty — that rewrites the field
 * under somebody clearing it to type a number they can actually remember.
 */
function arm() {
  if (settings.castReceive && settings.castAsk && !settings.castCode)
    settings.castCode = newCode()
}

/** Why the last Stop didn't fully land, for the screen it was pressed on. */
const stopped = ref('')

/**
 * The Stop that matters. Leaving the player is the ordinary way to use a cast,
 * and the player's own button goes with it — so this is where a cast is stopped
 * most of the time, and it has to do the whole job: tell the other device to
 * leave the film, then stop serving it.
 */
async function stopSharing() {
  television.forget()
  const problem = await stopCast(settings.castTarget)
  stopped.value = problem?.message ?? ''
  sharing.value = false
  await downloads.giveBack()
}

/**
 * Only Android can tell a metered network from a free one, so only there is
 * there a setting to make about it (see `meteredNetwork`).
 */
const canMeter = meteredNetwork() !== null

/**
 * Android already keeps downloading with the app off screen — that is what
 * `DownloadService` is — so the close button is a desktop question and the
 * setting only appears there.
 */
const canHide = isDesktop()

/**
 * The limits on offer. Stops rather than a range: nobody wants 3.5 MiB/s, and
 * a hundred half-megabyte steps is what made this a slider a remote couldn't
 * cross. A value saved by that slider starts from the nearest stop.
 */
const LIMITS = [0, 0.5, 1, 2, 5, 10, 20, 50]

/** MiB/s, matching what the engine reports and the downloads drawer shows. */
function label(value: number) {
  return value > 0 ? $t('{rate} MiB/s', { rate: value }) : $t('Automatic')
}

/**
 * The VPN kill switch (src-tauri/src/vpn.rs). Polled while the page is open,
 * because a tunnel connecting or dropping is exactly what somebody here is
 * waiting to see.
 */
const vpn = ref<EngineInterfaces | null>(null)
const vpnLoaded = ref(false)
const vpnError = ref('')

const { pause: stopReadingVpn } = useIntervalFn(readVpn, 3000)

async function readVpn() {
  vpn.value = await engineInterfaces()
  vpnLoaded.value = true
  // Nothing to bind here, and that won't change while the page is open.
  if (!vpn.value)
    stopReadingVpn()
}
onMounted(readVpn)

/** Whether the interface torrents are tied to is there right now. */
const tunnelUp = computed(() => !!vpn.value?.available.some(i => i.name === vpn.value?.bound))

/** '' is any connection: a select has no way to pick `null`. */
const interfaces = computed(() => {
  const up = (vpn.value?.available ?? []).map(i => ({
    value: i.name,
    title: i.addresses.length ? `${i.name} · ${i.addresses.join(', ')}` : i.name,
  }))
  // Still on the list while it's down, or the select would show nothing picked.
  const bound = vpn.value?.bound
  const gone = bound && !tunnelUp.value ? [{ value: bound, title: $t('{name} (not connected)', { name: bound }) }] : []
  return [{ value: '', title: $t('Any connection') }, ...gone, ...up]
})

async function bindTo(name: string | null) {
  vpnError.value = ''
  try {
    await bindEngine(name || null)
  }
  catch (e) {
    vpnError.value = String(e)
  }
  await readVpn()
}

/**
 * The SOCKS5 proxy torrents go through (src-tauri/src/proxy.rs) — `undefined`
 * in a browser, which has no engine to send anywhere. The fields are a draft:
 * the engine starts over with every change, so nothing is saved a letter at a
 * time.
 */
const proxy = ref<EngineProxy | null>()
const draft = reactive<EngineProxy>({ address: '', username: '', password: '' })
const showProxyPassword = ref(false)
/** Why it wasn't saved. */
const proxyError = ref('')
/** Why nothing gets through the one that is. */
const proxyProblem = ref('')
const proxyChecked = ref(false)

const PROXY_PROBLEMS: Record<string, () => string> = {
  address: () => $t('Write the address as host:port. Only SOCKS5 proxies work here.'),
  scheme: () => $t('Write the address as host:port. Only SOCKS5 proxies work here.'),
  login: () => $t('A username needs a password with it.'),
}
/** The same for one that is set, and so has torrents waiting behind it. */
const PROXY_DOWN: Record<string, () => string> = {
  unreachable: () => $t('{address} isn\'t answering, so torrents are stopped. They carry on when it does.', { address: proxy.value!.address }),
  login: () => $t('The proxy refused this username and password, so torrents are stopped.'),
  socks: () => $t('What answers at {address} is not a SOCKS5 proxy, so torrents are stopped.', { address: proxy.value!.address }),
}

async function readProxy() {
  proxy.value = await engineProxy()
  if (proxy.value)
    Object.assign(draft, proxy.value)
  await checkProxy()
}
onMounted(readProxy)

async function checkProxy() {
  if (!proxy.value)
    return
  const problem = await checkEngineProxy()
  proxyProblem.value = problem && (PROXY_DOWN[problem]?.() ?? problem)
  proxyChecked.value = true
}
// One that is down is one somebody here is busy bringing up.
useIntervalFn(() => proxyProblem.value && checkProxy(), 5000)

async function saveProxy(next: EngineProxy | null) {
  proxyError.value = ''
  try {
    await setEngineProxy(next)
  }
  catch (e) {
    proxyError.value = PROXY_PROBLEMS[String(e)]?.() ?? String(e)
    return
  }
  proxyProblem.value = ''
  proxyChecked.value = false
  await readProxy()
}
</script>

<template>
  <div class="flex flex-col gap-8">
    <settings-section
      :title="$t('Speed limits')"
      :hint="$t('Applies to all torrent traffic. At zero, downloads are unlimited and the app sets the seeding limit from the fastest upload this connection has managed.')"
      :keywords="$t('bandwidth, throttle, rate limit, download speed, upload speed, seeding, cap, slow internet')"
    >
      <settings-row :label="$t('Download')">
        <settings-stepper v-model="settings.downLimit" :values="LIMITS" :format="label" />
      </settings-row>
      <settings-row :label="$t('Upload')">
        <settings-stepper v-model="settings.upLimit" :values="LIMITS" :format="label" />
      </settings-row>

      <p class="text-body-small opacity-70">
        {{ $t('A limit you set here also applies during playback. Without one, seeding drops to a quarter of your connection while a film streams, so playback keeps up.') }}
      </p>
    </settings-section>

    <settings-section
      v-if="vpn"
      :title="$t('VPN')"
      :hint="$t('Tie torrents to your VPN\'s connection. If the VPN drops, downloading and seeding stop straight away instead of carrying on from your own address, and start again once it is back.')"
      :keywords="$t('kill switch, leak, privacy, tunnel, network interface, WireGuard, OpenVPN, bind')"
    >
      <v-select
        :model-value="vpn.bound ?? ''"
        :items="interfaces"
        :label="$t('Torrents use')"
        variant="solo-filled"
        hide-details
        @update:model-value="bindTo"
      />
      <p v-if="vpn.bound && tunnelUp" class="text-body-medium">
        {{ $t('Torrents only use {name}. If it goes away, they stop until it is back.', { name: vpn.bound }) }}
      </p>
      <p v-else-if="vpn.bound" class="text-body-medium text-warning">
        {{ $t('{name} is not connected, so torrents are stopped. They start again on their own when it is back.', { name: vpn.bound }) }}
      </p>
      <p class="text-body-small opacity-70">
        {{ $t('Pick the one your VPN creates, usually named tun, wg or utun, with the address your VPN gave you. Only torrent traffic is tied to it: searching sources, film details and subtitles use the normal connection.') }}
      </p>
      <p v-if="vpnError" class="text-body-small text-error">
        {{ vpnError }}
      </p>
    </settings-section>

    <!-- Where the engine can't be bound, the platform's own answer. -->
    <settings-section
      v-else-if="vpnLoaded && (onAndroid() || isDesktop())"
      :title="$t('VPN')"
      :hint="onAndroid()
        ? $t('Android can stop every app, this one included, when the VPN drops: in the system settings under VPN, turn on Always-on VPN and Block connections without VPN.')
        : $t('Windows can\'t tie torrents to one connection. Most VPN apps have a kill switch of their own that does the same job — turn that on.')"
      :keywords="$t('kill switch, leak, privacy, tunnel, network interface, WireGuard, OpenVPN, bind')"
    />

    <!-- Every platform with an engine, Windows and Android included: this needs
         nothing from the system, where tying to an interface does. -->
    <settings-section
      v-if="proxy !== undefined"
      :title="$t('Proxy')"
      :hint="$t('Send torrents through a SOCKS5 proxy, so the people you share with and the trackers see its address instead of yours. If it stops answering, torrents stop too.')"
      :keywords="$t('SOCKS5, SOCKS, hide IP address, privacy, anonymous, tunnel')"
    >
      <tv-field :label="$t('Address')">
        <v-text-field
          v-model.trim="draft.address"
          :label="$t('Address')"
          placeholder="127.0.0.1:1080"
          persistent-placeholder
          density="comfortable"
          variant="outlined"
          hide-details
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
        />
      </tv-field>

      <div class="flex flex-wrap gap-3">
        <tv-field :label="$t('Username')" class="min-w-56 flex-1">
          <v-text-field
            v-model="draft.username"
            :label="$t('Username')"
            density="comfortable"
            variant="outlined"
            hide-details
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
          />
        </tv-field>
        <tv-field :label="$t('Password')" class="min-w-56 flex-1">
          <v-text-field
            v-model="draft.password"
            :label="$t('Password')"
            :type="showProxyPassword ? 'text' : 'password'"
            density="comfortable"
            variant="outlined"
            hide-details
            autocomplete="off"
          />
        </tv-field>
      </div>

      <v-checkbox
        v-model="showProxyPassword"
        density="compact"
        hide-details
        :label="$t('Show password')"
      />

      <div class="flex flex-wrap gap-3">
        <v-btn variant="tonal" color="primary" :disabled="!draft.address" @click="saveProxy({ ...draft })">
          {{ $t('Use this proxy') }}
        </v-btn>
        <v-btn v-if="proxy" variant="text" @click="saveProxy(null)">
          {{ $t('Turn off') }}
        </v-btn>
      </div>

      <p v-if="proxyError" class="text-body-medium text-error">
        {{ proxyError }}
      </p>
      <p v-else-if="proxy && proxyProblem" class="text-body-medium text-warning">
        {{ proxyProblem }}
      </p>
      <p v-else-if="proxy && proxyChecked" class="text-body-medium">
        {{ $t('Torrents go through {address}.', { address: proxy.address }) }}
      </p>
      <p class="text-body-small opacity-70">
        {{ $t('Through a proxy nobody can connect to you, and some trackers can\'t be asked, so rarer titles may be slower or find nobody at all. Only torrent traffic uses it: searching sources, film details and subtitles use the normal connection.') }}
      </p>
    </settings-section>

    <settings-section
      v-if="canMeter"
      :title="$t('Mobile data')"
      :hint="$t('Downloads keep running when the app is off screen, which matters on a connection that charges for data.')"
      :keywords="$t('cellular, metered connection, data saver, data usage, hotspot, 4G, 5G, LTE')"
    >
      <v-switch
        v-model="settings.wifiOnly"
        color="primary"
        density="comfortable"
        hide-details
        :label="$t('Only download on Wi-Fi')"
        :description="$t('Downloads pause on mobile data or a metered hotspot, and start again on Wi-Fi. A film you pressed play on keeps streaming either way, because that is data you asked for. If you are back on Wi-Fi with the app closed, downloads resume the next time you open it.')"
      />
      <p class="text-body-medium">
        {{ downloads.metered
          ? $t('This connection is metered right now.')
          : $t('This connection is not metered right now.') }}
      </p>
    </settings-section>

    <settings-section
      v-if="canHide"
      :title="$t('Closing the window')"
      :hint="$t('The torrent engine runs inside the app, so closing the window stops downloads.')"
      :keywords="$t('system tray, tray icon, minimise, minimize, run in background, quit, exit, close button')"
    >
      <v-switch
        v-model="settings.closeToTray"
        color="primary"
        density="comfortable"
        hide-details
        :label="$t('Keep downloading in the background when the window is closed')"
        :description="$t('The window is hidden instead of the app quitting, and downloads carry on. Open it again from the tray icon, or by launching Ventic, which brings the window back instead of starting a second copy. Quit from the tray icon when you want it to stop.')"
      />
    </settings-section>

    <settings-section
      :title="$t('Casting')"
      :hint="$t('Play a film from one device on another one on this network. The film streams from the device that already has it, so nothing is downloaded twice and no account or server is involved.')"
      :keywords="$t('cast, send to TV, play on another device, receiver, pairing, second screen')"
    >
      <v-switch
        v-model="settings.castReceive"
        color="primary"
        density="comfortable"
        hide-details
        :label="$t('Let other devices play films on this one')"
        @update:model-value="arm"
      />

      <template v-if="settings.castReceive">
        <tv-field :label="$t('This device is called')">
          <v-text-field
            v-model="settings.castName"
            :label="$t('This device is called')"
            density="comfortable"
            variant="outlined"
            hide-details
          />
        </tv-field>

        <v-switch
          v-model="settings.castAsk"
          color="primary"
          density="comfortable"
          hide-details
          :label="$t('Ask for a pairing code')"
          @update:model-value="arm"
        />

        <!-- The code is editable, not just re-rollable: four random digits are
             four digits nobody remembers, and the one thing this guards is a
             television in your own front room. Any length, so a household can
             use a number it already knows. -->
        <div v-if="settings.castAsk" class="flex flex-wrap items-start gap-3">
          <tv-field :label="$t('Pairing code')" class="min-w-48 flex-1">
            <v-text-field
              v-model.trim="settings.castCode"
              :label="$t('Pairing code')"
              density="comfortable"
              variant="outlined"
              inputmode="numeric"
              maxlength="8"
              autocomplete="off"
              spellcheck="false"
              hide-details
            />
          </tv-field>
          <v-btn variant="text" class="mt-2" :prepend-icon="mdiRefresh" @click="settings.castCode = newCode()">
            {{ $t('New code') }}
          </v-btn>
        </div>

        <div>
          <div class="text-headline-small tabular-nums">
            {{ address || '—' }}
          </div>
          <div class="text-label-medium opacity-70">
            {{ $t('Address on this network') }}
          </div>
        </div>

        <p v-if="settings.castAsk" class="text-body-medium opacity-70">
          {{ $t('Type these into the other device when it asks. The code stops anyone else on this network from putting something on your screen, so it never travels in a backup.') }}
        </p>
        <p v-else class="text-body-medium text-warning">
          {{ $t('Without a code, anything on this network can play a film on this screen. That is fine at home, but worth switching back on anywhere else.') }}
        </p>

        <!-- An empty code with the switch on answers nothing and looks like a
             device that has simply stopped working. -->
        <p v-if="settings.castAsk && !settings.castCode" class="text-body-small text-error">
          {{ $t('Set a code, or turn the code off. Until you do one of the two, this device answers nothing.') }}
        </p>
      </template>

      <div v-if="sharing" class="flex flex-col gap-2">
        <div class="flex flex-wrap items-center gap-3">
          <p class="text-body-medium">
            <v-icon :icon="mdiCast" size="18" class="mr-1" />
            {{ settings.castTarget
              ? $t('This device is streaming a film to {device} right now.', { device: settings.castTarget.name })
              : $t('This device is streaming a film to another one right now.') }}
          </p>
          <v-btn variant="tonal" :prepend-icon="mdiStop" @click="stopSharing">
            {{ $t('Stop casting') }}
          </v-btn>
        </div>
        <p class="text-body-small opacity-70">
          {{ $t('Stopping tells the other device to leave the film, then stops serving it from here.') }}
        </p>
      </div>

      <p v-else-if="stopped" class="text-body-small text-error">
        {{ stopped }}
      </p>
    </settings-section>

    <settings-section :title="$t('Right now')" :hint="$t('Live totals from the torrent engine.')" :keywords="$t('statistics, stats, current speed, status, engine')">
      <div class="flex flex-wrap gap-6">
        <div>
          <div class="text-headline-small tabular-nums">
            {{ downloads.speed.down.toFixed(1) }} <span class="text-body-medium opacity-70">MiB/s</span>
          </div>
          <div class="text-label-medium opacity-70">
            {{ $t('Download') }}
          </div>
        </div>
        <div>
          <div class="text-headline-small tabular-nums">
            {{ downloads.speed.up.toFixed(1) }} <span class="text-body-medium opacity-70">MiB/s</span>
          </div>
          <div class="text-label-medium opacity-70">
            {{ $t('Upload') }}
          </div>
        </div>
        <div>
          <div class="text-headline-small tabular-nums">
            {{ downloads.counts.all }}
          </div>
          <div class="text-label-medium opacity-70">
            {{ $t('Torrents') }} · {{ downloads.offline ? $t('engine offline') : $t('engine running') }}
          </div>
        </div>
      </div>
    </settings-section>
  </div>
</template>
