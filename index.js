"use strict";

const https = require("https");
const { version: PLUGIN_VERSION } = require("./package.json");

const PLUGIN_NAME = "homebridge-smartthings-v3";
const PLATFORM_NAME = "SmartThingsPATPlatform";
const API_HOST = "api.smartthings.com";
const DEVELOPER_NAME = "WeepingAngel/Crafttino21";
const STARTUP_ASCII_BANNER = [
  "███████╗███╗   ███╗ █████╗ ██████╗ ████████╗████████╗██╗  ██╗██╗███╗   ██╗ ██████╗ ███████╗",
  "██╔════╝████╗ ████║██╔══██╗██╔══██╗╚══██╔══╝╚══██╔══╝██║  ██║██║████╗  ██║██╔════╝ ██╔════╝",
  "███████╗██╔████╔██║███████║██████╔╝   ██║      ██║   ███████║██║██╔██╗ ██║██║  ███╗███████╗",
  "╚════██║██║╚██╔╝██║██╔══██║██╔══██╗   ██║      ██║   ██╔══██║██║██║╚██╗██║██║   ██║╚════██║",
  "███████║██║ ╚═╝ ██║██║  ██║██║  ██║   ██║      ██║   ██║  ██║██║██║ ╚████║╚██████╔╝███████║",
  "╚══════╝╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝      ╚═╝   ╚═╝  ╚═╝╚═╝╚═╝  ╚═══╝ ╚═════╝ ╚══════╝"
].join("\n");

module.exports = (api) => {
  api.registerPlatform(PLUGIN_NAME, PLATFORM_NAME, SmartThingsPlatform);
};

class SmartThingsPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.config = config || {};
    this.api = api;
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;
    this.cachedAccessories = new Map();
    this.deviceHandlers = new Map();
    this.refreshTimer = null;

    this.token = String(this.config.token || process.env.SMARTTHINGS_TOKEN || "").trim();
    this.refreshInterval = Number(this.config.refreshInterval || 60);
    this.refreshInterval = Number.isFinite(this.refreshInterval) && this.refreshInterval > 0 ? this.refreshInterval : 60;
    this.debug = !!this.config.debug;
    this.welcomeBanner = this.config.welcomeBanner !== false;
    this.includeDeviceIds = new Set(
      Array.isArray(this.config.includeDeviceIds)
        ? this.config.includeDeviceIds.map((id) => String(id).trim()).filter(Boolean)
        : []
    );

    if (!this.token) {
      this.log.error("No SmartThings PAT found. Set 'token' in the platform config or use SMARTTHINGS_TOKEN as an environment variable.");
    }

    this.api.on("didFinishLaunching", async () => {
      await this.discoverDevices();
      this.startPolling();
      if (this.welcomeBanner) {
        this.logStartupBanner();
      }
    });
  }

  configureAccessory(accessory) {
    const deviceId = accessory.context?.deviceId;
    if (deviceId) {
      this.cachedAccessories.set(deviceId, accessory);
    }
  }

  async discoverDevices() {
    if (!this.token) {
      return;
    }

    let devices = [];
    try {
      const response = await this.requestJson("GET", "/v1/devices");
      devices = Array.isArray(response.items) ? response.items : [];
    } catch (error) {
      this.log.error(`Failed to load SmartThings device list: ${error.message}`);
      return;
    }

    if (this.includeDeviceIds.size > 0) {
      devices = devices.filter((d) => this.includeDeviceIds.has(d.deviceId));
    }

    const seenIds = new Set();

    for (const device of devices) {
      if (!device?.deviceId) {
        continue;
      }

      const deviceId = device.deviceId;
      seenIds.add(deviceId);

      let accessory = this.cachedAccessories.get(deviceId);
      if (!accessory) {
        const uuid = this.api.hap.uuid.generate(deviceId);
        const name = device.label || device.name || `SmartThings ${deviceId.slice(0, 6)}`;
        accessory = new this.api.platformAccessory(name, uuid);
        accessory.context.deviceId = deviceId;
        accessory.context.deviceName = name;
        accessory.context.capabilities = extractCapabilities(device);
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.cachedAccessories.set(deviceId, accessory);
        this.log.info(`Added accessory: ${name} (${deviceId})`);
      } else {
        accessory.context.deviceName = device.label || device.name || accessory.displayName;
        accessory.context.capabilities = extractCapabilities(device);
      }

      const handler = new SmartThingsAccessory(this, accessory, device);
      this.deviceHandlers.set(deviceId, handler);
    }

    const stale = [];
    for (const [deviceId, accessory] of this.cachedAccessories.entries()) {
      if (!seenIds.has(deviceId)) {
        stale.push(accessory);
        this.cachedAccessories.delete(deviceId);
        this.deviceHandlers.delete(deviceId);
      }
    }
    if (stale.length > 0) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
      this.log.info(`Removed ${stale.length} accessory/accessories no longer found.`);
    }

    await this.refreshAllStatuses();
  }

  startPolling() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
    }
    const everyMs = Math.max(15, this.refreshInterval) * 1000;
    this.refreshTimer = setInterval(() => {
      this.refreshAllStatuses().catch((error) => {
        this.log.warn(`Status polling failed: ${error.message}`);
      });
    }, everyMs);
  }

  async refreshAllStatuses() {
    for (const handler of this.deviceHandlers.values()) {
      try {
        const status = await this.getDeviceStatus(handler.deviceId);
        handler.applyStatus(status);
      } catch (error) {
        this.log.warn(`Could not load status for ${handler.deviceId}: ${error.message}`);
      }
    }
  }

  async getDeviceStatus(deviceId) {
    return this.requestJson("GET", `/v1/devices/${encodeURIComponent(deviceId)}/status`);
  }

  async sendDeviceCommand(deviceId, capability, command, args = []) {
    const payload = {
      commands: [
        {
          component: "main",
          capability,
          command,
          arguments: args
        }
      ]
    };
    await this.requestJson("POST", `/v1/devices/${encodeURIComponent(deviceId)}/commands`, payload);
  }

  async requestJson(method, path, body) {
    const payload = body ? JSON.stringify(body) : undefined;

    const options = {
      hostname: API_HOST,
      path,
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/json"
      }
    };

    if (payload) {
      options.headers["Content-Type"] = "application/json";
      options.headers["Content-Length"] = Buffer.byteLength(payload);
    }

    if (this.debug) {
      this.log.debug(`[SmartThings] ${method} ${path}`);
    }

    return new Promise((resolve, reject) => {
      const req = https.request(options, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          const statusCode = res.statusCode || 0;

          if (statusCode < 200 || statusCode > 299) {
            return reject(new Error(`HTTP ${statusCode}: ${raw || "Unknown error"}`));
          }

          if (!raw) {
            return resolve({});
          }

          try {
            resolve(JSON.parse(raw));
          } catch (error) {
            reject(new Error(`Invalid JSON response: ${error.message}`));
          }
        });
      });

      req.on("error", reject);
      if (payload) {
        req.write(payload);
      }
      req.end();
    });
  }

  logStartupBanner() {
    const banner = [
      STARTUP_ASCII_BANNER,
      `Developer: ${DEVELOPER_NAME}`,
      `Plugin Version: ${PLUGIN_VERSION}`,
      `Loaded Devices: ${this.deviceHandlers.size}`
    ].join("\n");

    for (const line of banner.split("\n")) {
      this.log.info(line);
    }
  }
}

class SmartThingsAccessory {
  constructor(platform, accessory, device) {
    this.platform = platform;
    this.accessory = accessory;
    this.deviceId = device.deviceId;
    this.name = device.label || device.name || accessory.displayName;
    this.capabilities = new Set(extractCapabilities(device));
    this.state = {};

    this.configureServices(device);
  }

  configureServices(device) {
    const { Service, Characteristic } = this.platform;

    const info = this.accessory.getService(Service.AccessoryInformation) || this.accessory.addService(Service.AccessoryInformation);
    info
      .setCharacteristic(Characteristic.Manufacturer, device?.manufacturerName || "Samsung SmartThings")
      .setCharacteristic(Characteristic.Model, device?.presentationId || device?.deviceTypeName || "Smart Device")
      .setCharacteristic(Characteristic.SerialNumber, this.deviceId);

    if (this.capabilities.has("lock")) {
      this.primaryService = this.accessory.getService(Service.LockMechanism) || this.accessory.addService(Service.LockMechanism);
      this.primaryService.getCharacteristic(Characteristic.LockTargetState).onSet(this.setLockTargetState.bind(this));
      this.primaryService.getCharacteristic(Characteristic.LockCurrentState).onGet(this.getLockCurrentState.bind(this));
      this.primaryService.getCharacteristic(Characteristic.LockTargetState).onGet(this.getLockTargetState.bind(this));
      return;
    }

    const isLight = this.capabilities.has("switch") && (this.capabilities.has("switchLevel") || looksLikeLight(device));
    if (isLight) {
      this.primaryService = this.accessory.getService(Service.Lightbulb) || this.accessory.addService(Service.Lightbulb);
    } else if (this.capabilities.has("outlet")) {
      this.primaryService = this.accessory.getService(Service.Outlet) || this.accessory.addService(Service.Outlet);
    } else if (this.capabilities.has("switch")) {
      this.primaryService = this.accessory.getService(Service.Switch) || this.accessory.addService(Service.Switch);
    }

    if (this.primaryService) {
      this.primaryService.getCharacteristic(Characteristic.On).onSet(this.setOn.bind(this)).onGet(this.getOn.bind(this));
      if (isLight && this.capabilities.has("switchLevel")) {
        this.primaryService
          .getCharacteristic(Characteristic.Brightness)
          .setProps({ minStep: 1 })
          .onSet(this.setBrightness.bind(this))
          .onGet(this.getBrightness.bind(this));
      }
    }

    if (this.capabilities.has("contactSensor")) {
      this.contactService = this.accessory.getService(Service.ContactSensor) || this.accessory.addService(Service.ContactSensor);
    }
    if (this.capabilities.has("motionSensor")) {
      this.motionService = this.accessory.getService(Service.MotionSensor) || this.accessory.addService(Service.MotionSensor);
    }
    if (this.capabilities.has("temperatureMeasurement")) {
      this.tempService = this.accessory.getService(Service.TemperatureSensor) || this.accessory.addService(Service.TemperatureSensor);
    }
    if (this.capabilities.has("relativeHumidityMeasurement")) {
      this.humidityService = this.accessory.getService(Service.HumiditySensor) || this.accessory.addService(Service.HumiditySensor);
    }
    if (this.capabilities.has("waterSensor")) {
      this.leakService = this.accessory.getService(Service.LeakSensor) || this.accessory.addService(Service.LeakSensor);
    }
  }

  applyStatus(statusPayload) {
    const { Characteristic } = this.platform;
    const main = statusPayload?.components?.main || {};

    const sw = main.switch?.switch?.value;
    if (typeof sw === "string") {
      this.state.on = sw === "on";
      if (this.primaryService?.testCharacteristic(Characteristic.On)) {
        this.primaryService.updateCharacteristic(Characteristic.On, this.state.on);
      }
    }

    const lvl = main.switchLevel?.level?.value;
    if (typeof lvl === "number") {
      this.state.brightness = clamp(Math.round(lvl), 0, 100);
      if (this.primaryService?.testCharacteristic(Characteristic.Brightness)) {
        this.primaryService.updateCharacteristic(Characteristic.Brightness, this.state.brightness);
      }
    }

    const lockState = main.lock?.lock?.value;
    if (typeof lockState === "string" && this.primaryService?.testCharacteristic(Characteristic.LockCurrentState)) {
      const current = lockState === "locked" ? Characteristic.LockCurrentState.SECURED : Characteristic.LockCurrentState.UNSECURED;
      const target = lockState === "locked" ? Characteristic.LockTargetState.SECURED : Characteristic.LockTargetState.UNSECURED;
      this.state.lockCurrentState = current;
      this.state.lockTargetState = target;
      this.primaryService.updateCharacteristic(Characteristic.LockCurrentState, current);
      this.primaryService.updateCharacteristic(Characteristic.LockTargetState, target);
    }

    const contact = main.contactSensor?.contact?.value;
    if (typeof contact === "string" && this.contactService) {
      const hk = contact === "closed" ? Characteristic.ContactSensorState.CONTACT_DETECTED : Characteristic.ContactSensorState.CONTACT_NOT_DETECTED;
      this.contactService.updateCharacteristic(Characteristic.ContactSensorState, hk);
    }

    const motion = main.motionSensor?.motion?.value;
    if (typeof motion === "string" && this.motionService) {
      this.motionService.updateCharacteristic(Characteristic.MotionDetected, motion === "active");
    }

    const tempValue = main.temperatureMeasurement?.temperature?.value;
    const tempUnit = main.temperatureMeasurement?.temperature?.unit;
    if (typeof tempValue === "number" && this.tempService) {
      const celsius = tempUnit === "F" ? ((tempValue - 32) * 5) / 9 : tempValue;
      this.tempService.updateCharacteristic(Characteristic.CurrentTemperature, clamp(celsius, -100, 100));
    }

    const humidity = main.relativeHumidityMeasurement?.humidity?.value;
    if (typeof humidity === "number" && this.humidityService) {
      this.humidityService.updateCharacteristic(Characteristic.CurrentRelativeHumidity, clamp(humidity, 0, 100));
    }

    const leak = main.waterSensor?.water?.value;
    if (typeof leak === "string" && this.leakService) {
      const hk = leak === "wet" ? Characteristic.LeakDetected.LEAK_DETECTED : Characteristic.LeakDetected.LEAK_NOT_DETECTED;
      this.leakService.updateCharacteristic(Characteristic.LeakDetected, hk);
    }
  }

  async setOn(value) {
    const on = !!value;
    await this.platform.sendDeviceCommand(this.deviceId, "switch", on ? "on" : "off");
    this.state.on = on;
  }

  getOn() {
    return !!this.state.on;
  }

  async setBrightness(value) {
    const level = clamp(Math.round(Number(value) || 0), 0, 100);
    if (level > 0 && !this.state.on) {
      await this.platform.sendDeviceCommand(this.deviceId, "switch", "on");
    }
    await this.platform.sendDeviceCommand(this.deviceId, "switchLevel", "setLevel", [level]);
    this.state.brightness = level;
    this.state.on = level > 0;
  }

  getBrightness() {
    return typeof this.state.brightness === "number" ? this.state.brightness : 100;
  }

  async setLockTargetState(value) {
    const { Characteristic } = this.platform;
    const target = Number(value) === Characteristic.LockTargetState.SECURED ? "lock" : "unlock";
    await this.platform.sendDeviceCommand(this.deviceId, "lock", target);
    this.state.lockTargetState = Number(value);
  }

  getLockCurrentState() {
    const { Characteristic } = this.platform;
    return this.state.lockCurrentState ?? Characteristic.LockCurrentState.UNSECURED;
  }

  getLockTargetState() {
    const { Characteristic } = this.platform;
    return this.state.lockTargetState ?? Characteristic.LockTargetState.UNSECURED;
  }
}

function clamp(num, min, max) {
  return Math.min(Math.max(num, min), max);
}

function extractCapabilities(device) {
  const caps = device?.components?.find((c) => c.id === "main")?.capabilities || [];
  return caps.map((cap) => (typeof cap === "string" ? cap : cap?.id)).filter(Boolean);
}

function looksLikeLight(device) {
  const type = String(device?.deviceTypeName || "").toLowerCase();
  const label = String(device?.label || "").toLowerCase();
  return type.includes("light") || type.includes("bulb") || label.includes("light") || label.includes("lampe");
}
