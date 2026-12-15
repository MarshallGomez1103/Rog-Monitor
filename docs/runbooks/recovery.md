# Recovery Runbook (Quick Entry)

For full step-by-step TTY instructions (power limits, battery charge limit, thermal guardian, login issues, and permission verification), see [docs/RECOVERY.md](../RECOVERY.md).

## Safe-Mode Script (`rog-monitor-safe-mode.sh`)

From a TTY (`Ctrl+Alt+F3`) or terminal, target the root-owned installed copy first (fall back to the repository copy only if missing):

```bash
SAFE=/usr/local/libexec/rog-monitor/rog-monitor-safe-mode.sh
[ -f "$SAFE" ] || SAFE=scripts/rog-monitor-safe-mode.sh
```

| Command | Effect |
| --- | --- |
| `sudo bash "$SAFE" status` | Prints `active` and `enabled` state for ROG Monitor system services. |
| `sudo bash "$SAFE" disable` | Stops and disables all ROG Monitor root services (`rog-power-source`, `rog-profile-sync`, `rog-thermal-guardian`, `rog-monitor-helper.socket`/`.service`). Keeps config files. Reboot afterwards. |
| `sudo bash "$SAFE" no-auto-profile` | Disables only `rog-power-source.service` and its AC/battery udev rule. |
| `sudo bash "$SAFE" uninstall` | Disables services and removes installed units, helpers, polkit policy/rule, RAPL tmpfiles rule, and `/usr/local/lib/rog-monitor`. Keeps `/etc/rog-monitor/` and `/etc/asusd/`. |
| `sudo bash "$SAFE" uninstall --purge` | Same as `uninstall`, plus deletes `/etc/rog-monitor/` and installed `asusd.env`. |
| `bash "$SAFE" uninstall --dry-run` | Prints uninstall actions without modifying the system or requiring root. |

Re-enable system integrations later from the app (**System -> Maintenance -> Reinstall / Repair**) or with `sudo bash scripts/install-system.sh`.

## Fan-Curve Reset

To restore built-in default fan curves:

```bash
mv ~/.config/rog-monitor/fan-curves.json ~/.config/rog-monitor/fan-curves.json.bak
sudo systemctl restart rog-profile-sync.service
```

To return fan control immediately to firmware (`pwm*_enable=2`):

```bash
sudo systemctl disable --now rog-profile-sync.service
for d in /sys/class/hwmon/hwmon*; do
  [ "$(cat "$d/name" 2>/dev/null)" = asus_custom_fan_curve ] || continue
  for n in 1 2 3 4 5 6; do [ -e "$d/pwm${n}_enable" ] && echo 2 | sudo tee "$d/pwm${n}_enable" >/dev/null; done
done
```

If fans are stuck at a fixed speed after a killed calibration/benchmark:

```bash
sudo rm -f /run/rog-monitor/calibrating
sudo systemctl restart rog-profile-sync.service
```

See [docs/RECOVERY.md](../RECOVERY.md) for power-limit (`asus-armoury`), battery-limit, thermal guardian, and login recovery commands.
