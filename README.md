# Muse S Athena — Brain, fNIRS & Computer-Use Sync Chrome Extension

<p align="center">
  <img src="screenshot.png" alt="Muse S Athena — Brain & Computer-Use Sync Chrome Extension" width="720" />
</p>

An experimental Manifest V3 Chrome Extension that connects directly to the **Muse S Athena (MS-03)** (and Classic Muse headbands) via Web Bluetooth and synchronizes a continuous multi-modal physiological log with computer-use telemetry—clicks + DOM selectors, keyboard bursts/WPM/IKI, scroll depth, mouse kinematics, URL/tab transitions, optional webcam rPPG, and event-driven + periodic JPEG screenshots.

---

## Quick Start (Zero Build Step Required)

1. Clone this repository:
   ```bash
   git clone https://github.com/kylemath/MuseChromeExtension.git
   ```
2. Open Google Chrome and navigate to `chrome://extensions`.
3. Toggle **Developer mode** ON (top-right corner).
4. Click **Load unpacked** and select the `chrome-extension/` folder inside this repository.
5. Pin the **Muse S Athena — Brain & Computer-Use Sync Logger** icon in your Chrome toolbar.
6. Click the extension toolbar icon and click **Connect Muse** (or **Simulate** to test immediately without hardware):
   - Clicking **Connect Muse** opens a lightweight, pinned **BLE Bridge** tab (`ble-bridge.html`) that maintains the persistent Web Bluetooth GATT connection across all tabs as you browse.
   - Select your **Muse S Athena** from Chrome's Bluetooth chooser dialog.
7. Click **Start Synced Recording** in the Popup or BLE Bridge and use your computer normally.
8. Click **Export Full Bundle (.tar)** at any time to export the synchronized CSVs, JSONL stream, JPEG screenshots folder, and starter Python correlation script (`analyze_session.py`).

---

## Real-Time Physiological Measures Computed

| Modality | Sensor Source | Exported Columns & Physiological Measures |
|---|---|---|
| **EEG Band Powers** | 4-ch 256 Hz (`TP9, AF7, AF8, TP10`), 2.0s Hanning FFT | Relative (`delta_rel`, `theta_rel`, `alpha_rel`, `beta_rel`, `gamma_rel`) & Absolute ($\mu\text{V}^2$) band powers + session z-scores (`alpha_z`, `focus_z`) |
| **Cognitive & Affective Indices** | 256 Hz EEG | **Focus Index** ($\frac{\beta_{rel}}{\alpha_{rel} + \theta_{rel}}$), **Calm Index** ($\frac{\alpha_{rel}}{\theta_{rel}}$), **Frontal Alpha Asymmetry (FAA)** ($\ln P_{\alpha,\text{AF8}} - \ln P_{\alpha,\text{AF7}}$) |
| **Prefrontal Hemodynamics (fNIRS)** | 64 Hz Dual-Wavelength Optics (730 nm & 850 nm) | **Oxyhemoglobin ($\Delta\text{HbO}_2$, $\mu\text{M}$)**, **Deoxyhemoglobin ($\Delta\text{HHb}$, $\mu\text{M}$)**, and **Total Hemoglobin ($\Delta\text{HbT}$, $\mu\text{M}$)** via the Modified Beer-Lambert Law (`hbo2_uM`, `hhb_uM`, `hbt_uM`, plus left/right hemisphere channels) |
| **Cardiovascular (PPG & rPPG)** | 64 Hz Optical Cardiac Band (0.7–3.5 Hz) or Webcam rPPG | **Heart Rate (`heart_rate_bpm`)**, **Heart Rate Variability (`hrv_rmssd_ms`)**, and `hr_confidence` |
| **Head Motion & Quality** | 52 Hz 6-Axis IMU + EEG StdDev | **Head Angular Velocity (`head_angular_vel_deg_s`)**, **Stillness Score (`stillness_score_pct`)**, per-electrode standard deviation (`sd_tp9_uV`..`sd_tp10_uV`), and automated `state_tags` |

---

## Exported Dataset Bundle Structure

Clicking **Export Full Bundle (.tar)** exports a single uncompressed `.tar` archive containing:

- `physiology_timeseries.csv` — Continuous 4 Hz (250 ms) physiological state ticks aligned with active URL/domain, recent 10-second click/key/scroll density, and current screenshot ID.
- `computer_use_events.csv` — Every mouse click (with CSS selector path, tag, element text, and coordinates), keyboard burst (WPM, mean inter-key interval, backspace count, and optional key text), scroll event, mouse kinematics window, tab/URL transition, and manual tag, **pre-joined with the instantaneous physiological state vector and screenshot filename**.
- `session_bundle.jsonl` — Unified newline-delimited JSON stream (`physio_tick`, `computer_event`, `screenshot_meta`).
- `raw_eeg_optics.csv` — High-frequency raw 256 Hz EEG and 64 Hz Optical samples (when *Save Raw 256 Hz EEG & 64 Hz Optics Stream* is enabled).
- `screenshots/shot_00001.jpg ...` — Event-driven (click, navigation, manual tag) and periodic JPEG screenshots.
- `analyze_session.py` — Starter Python script (`pandas` / `numpy`) to summarize and correlate computer-use moments with physiological states.

---

## Repository Structure

```text
MuseChromeExtension/
├── chrome-extension/          # Load this folder unpacked in chrome://extensions
│   ├── manifest.json          # Manifest V3 extension definition
│   ├── ble-bridge.html        # Persistent Web Bluetooth bridge & live DSP dashboard
│   ├── popup.html             # Toolbar popup UI
│   ├── src/
│   │   ├── background.js      # Service worker, event sync & storage orchestration
│   │   ├── ble-bridge.js      # BLE bridge controller & live visualization
│   │   ├── content.js         # DOM click/keyboard/scroll telemetry collector
│   │   ├── popup.js           # Toolbar popup controller
│   │   ├── styles.css         # Shared dark-mode UI styles
│   │   ├── ble/               # Muse S Athena & Classic Web Bluetooth GATT decoders
│   │   ├── dsp/               # FFT band power, 60 Hz notch, MBLL fNIRS, PPG HR/HRV
│   │   ├── storage/           # IndexedDB session store, CSV/JSONL & POSIX TAR exporter
│   │   └── webcam/            # Optional webcam rPPG (POS) heart-rate estimator
│   └── tests/
│       └── verify-dsp-and-export.mjs
├── catalogue.json             # Homepage catalogue metadata
├── screenshot.png             # Extension UI preview
└── LICENSE                    # MIT License
```

---

## Running Verification Tests

The DSP, BLE decoder, rPPG, and TAR exporter unit tests run directly with Node.js (no dependencies required):

```bash
node chrome-extension/tests/verify-dsp-and-export.mjs
```

---

## License

MIT License — see [LICENSE](LICENSE) for details.
