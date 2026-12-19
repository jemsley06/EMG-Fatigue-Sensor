// Web Bluetooth client for firmware/emg_ble. Chrome / Edge on desktop or Android only.

export const EMG_SERVICE = "8f6f0001-5a3e-4b8b-9d5c-6e2f6a0b1c01";
export const INFO_CHAR = "8f6f0002-5a3e-4b8b-9d5c-6e2f6a0b1c01";
export const DATA_CHAR = "8f6f0003-5a3e-4b8b-9d5c-6e2f6a0b1c01";

export type SampleBlock = {
  raw: Uint16Array; // ADC counts
  t0Us: number; // unwrapped device timestamp of raw[0], microseconds
  lostSamples: number; // samples missing between this packet and the previous one
};

export type DeviceInfo = { name: string; fs: number; adcBits: number; protocol: number };

export function bluetoothSupport(): string | null {
  if (typeof navigator === "undefined") return "Not running in a browser.";
  if (!("bluetooth" in navigator)) {
    return "This browser does not support Web Bluetooth. Use Chrome or Edge on a desktop or Android.";
  }
  if (!window.isSecureContext) return "Web Bluetooth needs HTTPS (or localhost).";
  return null;
}

export class EmgDevice {
  private device: BluetoothDevice | null = null;
  private dataChar: BluetoothRemoteGATTCharacteristic | null = null;
  private lastSeq = -1;
  private lastT32 = -1;
  private wraps = 0;
  private lastCount = 0;
  info: DeviceInfo | null = null;

  constructor(
    private onBlock: (b: SampleBlock) => void,
    private onDisconnect: () => void,
  ) {}

  async connect(): Promise<DeviceInfo> {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [EMG_SERVICE] }, { namePrefix: "EMG-" }],
      optionalServices: [EMG_SERVICE],
    });
    this.device = device;
    device.addEventListener("gattserverdisconnected", this.handleDisconnect);
    const server = await device.gatt!.connect();
    const svc = await server.getPrimaryService(EMG_SERVICE);
    const infoView = await (await svc.getCharacteristic(INFO_CHAR)).readValue();
    this.info = {
      name: device.name ?? "EMG device",
      fs: infoView.getUint32(0, true),
      adcBits: infoView.getUint16(4, true),
      protocol: infoView.getUint16(6, true),
    };
    this.lastSeq = -1;
    this.lastT32 = -1;
    this.wraps = 0;
    this.dataChar = await svc.getCharacteristic(DATA_CHAR);
    this.dataChar.addEventListener("characteristicvaluechanged", this.handleData);
    await this.dataChar.startNotifications();
    return this.info;
  }

  async disconnect() {
    try {
      if (this.dataChar) {
        this.dataChar.removeEventListener("characteristicvaluechanged", this.handleData);
        await this.dataChar.stopNotifications().catch(() => {});
      }
    } finally {
      this.device?.gatt?.disconnect();
    }
  }

  private handleDisconnect = () => {
    this.dataChar = null;
    this.onDisconnect();
  };

  private handleData = (ev: Event) => {
    const view = (ev.target as BluetoothRemoteGATTCharacteristic).value;
    if (!view || view.byteLength < 10) return;
    const seq = view.getUint32(0, true);
    const t32 = view.getUint32(4, true);
    const n = (view.byteLength - 8) >> 1;
    const raw = new Uint16Array(n);
    for (let i = 0; i < n; i++) raw[i] = view.getUint16(8 + 2 * i, true);

    if (this.lastT32 >= 0 && t32 < this.lastT32 && this.lastT32 - t32 > 2 ** 31) this.wraps++;
    this.lastT32 = t32;
    const t0Us = this.wraps * 2 ** 32 + t32;

    let lost = 0;
    if (this.lastSeq >= 0) {
      const missing = (seq - this.lastSeq - 1) >>> 0;
      if (missing > 0 && missing < 1e6) lost = missing * this.lastCount;
    }
    this.lastSeq = seq;
    this.lastCount = n;
    this.onBlock({ raw, t0Us, lostSamples: lost });
  };
}
