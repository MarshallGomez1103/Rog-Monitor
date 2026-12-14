"""Basic mode of the fleet: a server without Python 3.10+ (docs/fleet/spec.md, story F-5).

A fixed POSIX `sh` + `awk` script that reads /proc, /sys and `df` and prints one
small schema-1 line per interval: CPU usage and model, RAM, load, uptime, disks,
the hottest hwmon sensor and the biggest processes by RAM. Linux only, nothing
is copied to the server, no root. Text fields keep only safe characters, so the
line is always valid JSON; anything odd is still checked by fleet.parse_line.
The interval is the script's only argument.
"""

SCRIPT = r'''i="${1:-2}"
model=$(awk -F': *' '/^(model name|Hardware|cpu model)/{print $2; exit}' /proc/cpuinfo 2>/dev/null | tr -d '"\\\000-\037')
stat() { awk '/^cpu /{print $2+$3+$4+$5+$6+$7+$8+$9, $5+$6; exit}' /proc/stat; }
prev=$(stat)
while :; do
  sleep "$i"
  cur=$(stat)
  usage=$(echo "$prev $cur" | awk '{dt=$3-$1; di=$4-$2; if (dt>0) printf "%.1f", 100*(dt-di)/dt; else printf "null"}')
  prev=$cur
  mem=$(awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} /^(MemFree|Buffers|Cached):/{f+=$2} END{if (a==0) a=f; if (t>0) printf "\"ram_percent\":%.1f,\"ram_total_gb\":%.2f,\"ram_used_gb\":%.2f", 100*(t-a)/t, t/1048576, (t-a)/1048576; else printf "\"ram_percent\":null"}' /proc/meminfo)
  load=$(awk '{printf "[%s,%s,%s]", $1, $2, $3}' /proc/loadavg)
  up=$(awk '{printf "%s", $1}' /proc/uptime)
  disks=$(df -P -k 2>/dev/null | awk 'NR>1 && $1 ~ /^\/dev\// {m=$6; gsub(/[^A-Za-z0-9_.\/-]/, "", m); p=$5; sub(/%/, "", p); printf "%s{\"mount\":\"%s\",\"percent\":%d,\"used_gb\":%.1f,\"total_gb\":%.1f}", (n++ ? "," : ""), m, p, $3/1048576, $2/1048576}')
  temp=$(cat /sys/class/hwmon/hwmon*/temp*_input 2>/dev/null | awk 'BEGIN{m=0} $1+0>m{m=$1+0} END{if (m>0) printf "%.1f", m/1000; else printf "null"}')
  procs=$(ps -eo pid=,rss=,comm= 2>/dev/null | sort -k2 -n -r | head -8 | awk '{c=$3; gsub(/[^A-Za-z0-9_.:\/-]/, "", c); printf "%s{\"pid\":%d,\"mem_mb\":%d,\"name\":\"%s\"}", (n++ ? "," : ""), $1, $2/1024, c}')
  printf '{"schema":1,"mode":"basic","cpu":{"usage":%s,"max":%s,"model":"%s"},"sys":{%s,"load":%s,"uptime_s":%s,"disks":[%s]},"procs":[],"procs_mem":[%s]}\n' "$usage" "$temp" "$model" "$mem" "$load" "$up" "$disks" "$procs"
done'''


def command(interval=2.0):
    """The remote words for basic mode: sh -c SCRIPT rog-basic INTERVAL."""
    interval = min(max(float(interval), 0.5), 60.0)
    return ["sh", "-c", SCRIPT, "rog-basic", f"{interval:g}"]
