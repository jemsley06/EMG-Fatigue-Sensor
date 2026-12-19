// MyoWare 2.0 RAW -> ESP32 ADC1 -> Bluetooth Low Energy notifications.
//
// Pairs with the web app in web/ (Chrome or Edge, Web Bluetooth). No pairing PIN; the device
// advertises as "EMG-ESP32". Arduino-ESP32 core 3.x, built-in BLE library (no extra installs).
//
// Wiring: MyoWare powered from 3.3 V (at 5 V its output can exceed the ESP32's 3.3 V pin limit),
// RAW output -> EMG_PIN, grounds shared. Keep the laptop on battery while electrodes are on a person.
//
// Protocol (all little-endian):
//   Service  EMG_SERVICE_UUID
//   INFO  (read)    uint32 sample_rate_hz, uint16 adc_bits, uint16 protocol_version
//   DATA  (notify)  uint32 seq, uint32 t0_us, then N x uint16 raw ADC samples.
//                   t0_us is the read time of the first sample (low 32 bits of esp_timer, wraps
//                   every ~71 min; the app unwraps it). seq increments by 1 per packet, so the app
//                   can count dropped packets. N is chosen from the negotiated MTU (max 120).
//
// Sampling runs in loop() on core 1 with a busy-wait schedule (analogRead is not ISR-safe).
// Packets are built and sent by a FreeRTOS task on core 0, fed through a lock-free ring buffer.

#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <atomic>

#define EMG_SERVICE_UUID "8f6f0001-5a3e-4b8b-9d5c-6e2f6a0b1c01"
#define INFO_CHAR_UUID   "8f6f0002-5a3e-4b8b-9d5c-6e2f6a0b1c01"
#define DATA_CHAR_UUID   "8f6f0003-5a3e-4b8b-9d5c-6e2f6a0b1c01"

const int EMG_PIN = 34;                      // ADC1 only: ADC2 is unusable while the radio is on
const uint32_t FS_HZ = 2000;                 // 1 kHz aliases through MyoWare's gentle 498 Hz low-pass
const int64_t PERIOD_US = 1000000 / FS_HZ;
const uint16_t PROTOCOL_VERSION = 1;
const size_t MAX_SPP = 120;                  // samples per packet ceiling: 8 + 240 bytes
const size_t HEADER_BYTES = 8;

// ---- single-producer (core 1) / single-consumer (core 0) ring buffer ----
const size_t RING = 4096;                    // ~2 s at 2 kHz, power of two
static uint16_t ringVal[RING];
static uint32_t ringT[RING];
static std::atomic<uint32_t> head{0};        // written by sampler only
static std::atomic<uint32_t> tail{0};        // written by sender only
static volatile uint32_t overflows = 0;

static BLEServer* server = nullptr;
static BLECharacteristic* dataChar = nullptr;
static volatile bool connected = false;
static volatile uint16_t connId = 0;

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* s, esp_ble_gatts_cb_param_t* param) override {
    connId = param->connect.conn_id;
    connected = true;
    // Ask for a short connection interval (units of 1.25 ms): 7.5-15 ms.
    s->updateConnParams(param->connect.remote_bda, 6, 12, 0, 400);
    Serial.println("client connected");
  }
  void onDisconnect(BLEServer* s) override {
    connected = false;
    Serial.println("client disconnected, advertising again");
    delay(100);
    BLEDevice::startAdvertising();
  }
};

static size_t samplesPerPacket() {
  uint16_t mtu = server ? server->getPeerMTU(connId) : 23;
  if (mtu < 23) mtu = 23;
  size_t n = (mtu - 3 - HEADER_BYTES) / 2;   // 3 bytes of ATT header per notification
  return n > MAX_SPP ? MAX_SPP : n;
}

static void senderTask(void*) {
  uint8_t pkt[HEADER_BYTES + 2 * MAX_SPP];
  uint32_t seq = 0;
  for (;;) {
    if (!connected) {
      tail.store(head.load(std::memory_order_acquire), std::memory_order_release);  // discard backlog
      seq = 0;
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    size_t spp = samplesPerPacket();
    uint32_t h = head.load(std::memory_order_acquire);
    uint32_t t = tail.load(std::memory_order_relaxed);
    if (h - t < spp) {
      vTaskDelay(1);
      continue;
    }
    uint32_t t0 = ringT[t % RING];
    memcpy(pkt + 0, &seq, 4);
    memcpy(pkt + 4, &t0, 4);
    for (size_t i = 0; i < spp; i++) {
      uint16_t v = ringVal[(t + i) % RING];
      memcpy(pkt + HEADER_BYTES + 2 * i, &v, 2);
    }
    tail.store(t + spp, std::memory_order_release);
    dataChar->setValue(pkt, HEADER_BYTES + 2 * spp);
    dataChar->notify();
    seq++;
  }
}

void setup() {
  Serial.begin(115200);
  analogReadResolution(12);                  // 0-4095; default 11 dB attenuation covers ~0-3.1 V
  analogSetPinAttenuation(EMG_PIN, ADC_11db);

  BLEDevice::init("EMG-ESP32");
  BLEDevice::setMTU(247);                    // the client still has to accept; Chrome desktop does
  server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  BLEService* svc = server->createService(EMG_SERVICE_UUID);

  BLECharacteristic* info = svc->createCharacteristic(INFO_CHAR_UUID, BLECharacteristic::PROPERTY_READ);
  uint8_t infoBytes[8];
  uint16_t bits = 12;
  memcpy(infoBytes + 0, &FS_HZ, 4);
  memcpy(infoBytes + 4, &bits, 2);
  memcpy(infoBytes + 6, &PROTOCOL_VERSION, 2);
  info->setValue(infoBytes, sizeof(infoBytes));

  dataChar = svc->createCharacteristic(DATA_CHAR_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  dataChar->addDescriptor(new BLE2902());

  svc->start();
  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(EMG_SERVICE_UUID);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.println("advertising as EMG-ESP32");

  xTaskCreatePinnedToCore(senderTask, "ble_tx", 4096, nullptr, 2, nullptr, 0);
}

void loop() {
  // Schedule from the last *scheduled* time, not from now, so the rate does not drift.
  static int64_t next = esp_timer_get_time();
  static uint32_t lastReport = 0;
  while (esp_timer_get_time() < next) { /* busy-wait: sub-ms timing */ }
  int64_t now = esp_timer_get_time();
  uint16_t v = analogRead(EMG_PIN);
  next += PERIOD_US;
  if (now - next > 100000) next = now + PERIOD_US;   // fell >100 ms behind: resync, leave a gap

  uint32_t h = head.load(std::memory_order_relaxed);
  if (h - tail.load(std::memory_order_acquire) < RING) {
    ringVal[h % RING] = v;
    ringT[h % RING] = (uint32_t)now;        // actual read time, so the app can see jitter/gaps
    head.store(h + 1, std::memory_order_release);
  } else {
    overflows++;                             // BLE could not keep up; sample dropped
  }

  uint32_t ms = (uint32_t)(now / 1000);
  if (ms - lastReport > 5000) {
    lastReport = ms;
    Serial.printf("connected=%d spp=%u overflows=%u\n", connected, (unsigned)samplesPerPacket(),
                  (unsigned)overflows);
  }
}
