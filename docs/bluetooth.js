// The keyboard over Bluetooth. Windows and the browser keep a Bluetooth keyboard's HID reports to themselves, so this uses the keyboard's own
// GATT service instead, FFE0/FFE4, which carries the same 32-byte messages as the 2.4G link. It looks like a WebHID device to protocol.js.
// (Service FEE0 is the update channel of the radio chip itself. Never touch it.)
const SERVICE = 0xffe0, PIPE = 0xffe4;
export const supported = () => !!globalThis.navigator?.bluetooth;

export class BluetoothKeyboard extends EventTarget {
  vendorId = 0x0c45; productId = 0xfefe; collections = [{ usagePage: SERVICE, usage: PIPE }]; pipe = null;
  constructor(device) {
    super(); this.device = device;
    device.addEventListener("gattserverdisconnected", () => { this.pipe = null; this.dispatchEvent(new Event("disconnect")); });
    this.receive = (e) => { const data = e.target.value; if (data) this.dispatchEvent(Object.assign(new Event("inputreport"), { data })); };
  }
  get opened() { return !!this.pipe && this.device.gatt.connected; }
  async open() {
    const pipe = await (await (await this.device.gatt.connect()).getPrimaryService(SERVICE)).getCharacteristic(PIPE);
    await pipe.startNotifications(); pipe.addEventListener("characteristicvaluechanged", this.receive); this.pipe = pipe;
  }
  reopen() { return this.open(); }
  async close() { this.pipe?.removeEventListener("characteristicvaluechanged", this.receive); this.pipe = null; this.device.gatt.disconnect(); }
  sendReport(_, data) { return this.pipe.writeValueWithResponse(data); }
}
export async function request() { return new BluetoothKeyboard(await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: "MINI60HE" }], optionalServices: [SERVICE] })); }
