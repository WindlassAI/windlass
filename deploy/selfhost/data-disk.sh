#!/usr/bin/env bash
# Prepares a disk of its own for the engine's data: the whole disk becomes one LVM physical volume and volume group,
# holding a thin pool with one thin LV, formatted XFS and mounted at <mountpoint> with an fstab entry. The engine's
# data directory is <mountpoint>/data, owned by the engine's uid 1000: set SELFHOST_DATA_DIR to it. backup.sh then
# backs the engine up from an LVM thin snapshot of the LV, with the engine running (README: Engine data on its own
# disk).
#
#   sudo deploy/selfhost/data-disk.sh [--dry-run] <device> <mountpoint> [size]
#
# size is the thin LV's size in binary units (200G, 1.5T). The default is half the pool. A thin snapshot shares every
# block with the LV and takes pool space only as the engine overwrites or adds data while a backup runs, at most the
# LV's size; half the pool (about half the disk) therefore always leaves room for one snapshot even if the engine
# rewrote everything during the backup, and backup.sh refuses a snapshot without that room
# (SELFHOST_BACKUP_SNAPSHOT_RESERVE). A larger LV is accepted up to the pool's size; lower that reserve to match.
# Grow later with `lvextend -L <size> <vg>/<lv> && xfs_growfs <mountpoint>`, within the same limits.
#
# Run it again at any time: it checks the layout and completes whatever is missing. It refuses a device with
# partitions, a filesystem or other LVM data, unless that is exactly this layout. --dry-run inspects the device and
# prints what it would do. Names: SELFHOST_DATA_VG (windlass), SELFHOST_DATA_POOL (engine_pool), SELFHOST_DATA_LV
# (engine); SELFHOST_DATA_FSTAB (/etc/fstab) is for tests only.
set -euo pipefail
umask 022
usage="usage: data-disk.sh [--dry-run] <device> <mountpoint> [size]"
dry=0
if [[ ${1:-} == --dry-run ]]; then dry=1; shift; fi
(( $# >= 2 && $# <= 3 )) || { echo "$usage" >&2; exit 2; }
device=$1 mountpoint=$2 size=${3:-}
vg=${SELFHOST_DATA_VG:-windlass} pool=${SELFHOST_DATA_POOL:-engine_pool} lv=${SELFHOST_DATA_LV:-engine}
fstab=${SELFHOST_DATA_FSTAB:-/etc/fstab}
# The engine image runs as 1000:1000 (engine.Dockerfile).
owner=1000:1000

say() { echo "data-disk: $*"; }
die() { echo "data-disk: $*" >&2; exit "${2:-1}"; }
run() {
  if (( dry )); then echo "would run: $*"; else "$@"; fi
}

for name in "$vg" "$pool" "$lv"; do
  [[ $name =~ ^[A-Za-z0-9_][A-Za-z0-9_.+]{0,62}$ ]] || die "invalid LVM name $name (letters, digits, _ . +)" 2
done
[[ $vg != "$pool" && $pool != "$lv" ]] || die "the pool and LV names must differ" 2
[[ $mountpoint =~ ^/[A-Za-z0-9._/-]+$ && $mountpoint == "$(realpath -m -- "$mountpoint")" && $mountpoint != / ]] ||
  die "the mountpoint must be a normalized absolute path of letters, digits, . _ - and /" 2
case $mountpoint in /|/boot|/boot/*|/dev|/dev/*|/proc|/proc/*|/sys|/sys/*|/run|/run/*|/var/lib/docker|/var/lib/docker/*)
  die "refusing to mount over $mountpoint" 2 ;;
esac
size_bytes=
if [[ -n $size ]]; then
  [[ $size =~ ^[0-9]+(\.[0-9]+)?[KMGTP]$ ]] || die "size must be a number with K, M, G, T or P (binary units), e.g. 200G" 2
  size_bytes=$(numfmt --from=iec -- "$size")
fi
(( EUID == 0 )) || die "run as root (sudo); --dry-run too, since it reads the LVM state" 2
for tool in pvcreate vgcreate lvcreate pvs vgs lvs mkfs.xfs blkid wipefs lsblk findmnt blockdev chattr numfmt; do
  command -v "$tool" >/dev/null || die "$tool is missing (packages lvm2, xfsprogs, util-linux, e2fsprogs)" 2
done
# Without thin_check, LVM cannot activate a thin pool at boot.
command -v thin_check >/dev/null || [[ -x /usr/sbin/thin_check ]] || die "thin_check is missing: install thin-provisioning-tools" 2

device=$(realpath -e -- "$device") || die "no such device" 2
[[ -b $device ]] || die "$device is not a block device" 2
lvpath=/dev/$vg/$lv

# What is on the device: nothing, or exactly this layout (perhaps from an interrupted run).
state=
signatures=$(wipefs --no-act --noheadings --output TYPE -- "$device" | sort -u | paste -sd, -)
[[ -z $(lsblk -nro TYPE -- "$device" | grep -x part) ]] || die "$device has partitions; refusing it"
case $signatures in
  '') state=blank ;;
  LVM2_member)
    owner_vg=$(pvs --noheadings -o vg_name -- "$device" | tr -d ' ')
    if [[ -z $owner_vg ]]; then
      state=pv
    elif [[ $owner_vg == "$vg" ]]; then
      state=vg
    else
      die "$device belongs to volume group $owner_vg; refusing it"
    fi ;;
  *) die "$device holds $signatures; refusing it" ;;
esac
if [[ $state == blank ]]; then
  [[ -z $(lsblk -nro NAME -- "$device" | tail -n +2) ]] || die "$device is in use by another device; refusing it"
  ! findmnt -n --source "$device" >/dev/null || die "$device is mounted; refusing it"
fi
if [[ $state != vg ]] && vgs -- "$vg" >/dev/null 2>&1; then
  die "a volume group named $vg already exists on another device; set SELFHOST_DATA_VG"
fi

have_pool=0 have_lv=0
if [[ $state == vg ]]; then
  [[ $(vgs --noheadings -o pv_count -- "$vg" | tr -d ' ') == 1 ]] || die "volume group $vg spans other devices; refusing it"
  # Visible LVs only: the pool's hidden data, metadata and spare LVs belong to it. Backup snapshots of the LV
  # (tag wlp_backup) may be left by an interrupted backup; backup.sh removes them on its next run.
  while IFS='|' read -r name segtype pool_lv origin tags; do
    name=${name//[[:space:]]/}
    if [[ $name == "$pool" && $segtype == thin-pool ]]; then
      have_pool=1
    elif [[ $name == "$lv" && $segtype == thin && $pool_lv == "$pool" && -z $origin ]]; then
      have_lv=1
    elif [[ $segtype == thin && $pool_lv == "$pool" && $origin == "$lv" && ,$tags, == *,wlp_backup,* ]]; then
      :
    else
      die "volume group $vg holds $name ($segtype), which is not this layout; refusing it"
    fi
  done < <(lvs --noheadings --separator '|' -o lv_name,segtype,pool_lv,origin,lv_tags -- "$vg")
  (( have_pool || ! have_lv )) || die "LV $lv exists without the pool $pool; refusing it"
fi
say "$device: $( [[ $state == blank ]] && echo blank || echo "already part of this layout ($state)")"

# The thin pool takes the whole volume group. Its metadata is 1% of the disk (at least 64 MiB, at most LVM's
# limit of about 16 GiB): LVM's default is sized for the pool's data alone, and a snapshot's mappings add to it.
dev_mib=$(( $(blockdev --getsize64 "$device") / 1048576 ))
meta_mib=$(( dev_mib / 100 ))
(( meta_mib >= 64 )) || meta_mib=64
(( meta_mib <= 16000 )) || meta_mib=16000
# The LV's size, checked before anything changes. Rivet keeps 10% or 4 GiB of its filesystem free, whichever is
# more, and refuses to start without room beyond that, so the LV is at least 8 GiB.
min_lv=$(( 8 * 1073741824 ))
if (( ! have_pool )); then
  # The disk less the metadata and its spare copy; lvcreate reports the exact size.
  pool_bytes=$(( (dev_mib - 2 * meta_mib - 4) * 1048576 ))
else
  pool_bytes=$(lvs --noheadings --units b --nosuffix -o lv_size -- "$vg/$pool" | tr -d ' ')
fi
if (( ! have_lv )); then
  lv_bytes=${size_bytes:-$(( pool_bytes / 2 ))}
  (( lv_bytes <= pool_bytes )) || die "size $size is larger than the pool (about $(numfmt --to=iec "$pool_bytes")); the LV could fill it"
  (( lv_bytes >= min_lv )) || die "the LV would be $(numfmt --to=iec "$lv_bytes"); the engine needs at least 8 GiB (a disk of 17 GiB or more for the default size)"
fi

# Physical volume and volume group.
[[ $state != blank ]] || run pvcreate -qq -- "$device"
[[ $state == vg ]] || run vgcreate -qq -- "$vg" "$device"

if (( ! have_pool )); then
  run lvcreate -qq --yes --type thin-pool -l 100%FREE --poolmetadatasize "${meta_mib}m" -n "$pool" -- "$vg"
fi
(( dry )) || pool_bytes=$(lvs --noheadings --units b --nosuffix -o lv_size -- "$vg/$pool" | tr -d ' ')

# The thin LV: half the pool unless a size is given.
if (( ! have_lv )); then
  if [[ -z $size_bytes ]]; then
    size_bytes=$(( pool_bytes / 2 / 1048576 * 1048576 ))
  fi
  (( size_bytes <= pool_bytes )) || die "size $size is larger than the pool ($(numfmt --to=iec "$pool_bytes")); the LV could fill it"
  (( size_bytes * 2 <= pool_bytes )) ||
    say "warning: the LV is more than half the pool; a backup snapshot is not guaranteed room (see SELFHOST_BACKUP_SNAPSHOT_RESERVE)"
  run lvcreate -qq --yes --type thin -V "${size_bytes}b" --thinpool "$pool" -n "$lv" -- "$vg"
else
  size_bytes=$(lvs --noheadings --units b --nosuffix -o lv_size -- "$vg/$lv" | tr -d ' ')
  [[ -z $size ]] || say "LV $lv already exists ($(numfmt --to=iec "$size_bytes")); the size argument is ignored"
fi
say "pool $vg/$pool: $(numfmt --to=iec "$pool_bytes"); LV $vg/$lv: $(numfmt --to=iec "$size_bytes"); room for snapshots: $(numfmt --to=iec $(( pool_bytes - size_bytes ))) beyond a full LV"

# The filesystem. A new thin LV reads as zeros, so it has no signature until mkfs.
if (( have_lv )); then
  fstype=$(blkid -p -o value -s TYPE -- "$lvpath" || true)
else
  fstype=
fi
case $fstype in
  xfs) ;;
  '')
    # An LV left by an interrupted run has never been written to; anything else is not ours to format.
    if (( have_lv )) && [[ $(lvs --noheadings -o data_percent -- "$vg/$lv" | tr -d ' ') != 0.00 ]]; then
      die "$lvpath holds data but no filesystem; refusing to format it"
    fi
    run mkfs.xfs -q -- "$lvpath" ;;
  *) die "$lvpath holds $fstype, not XFS; refusing it" ;;
esac

# Mount. The empty mountpoint is made immutable while nothing is mounted on it, so that if the disk is ever missing,
# Docker cannot create SELFHOST_DATA_DIR (<mountpoint>/data) on the root filesystem and the engine fails to start
# instead of starting empty.
mounted_at=$(findmnt -n -o TARGET --source "$lvpath" 2>/dev/null | head -n 1 || true)
if [[ -n $mounted_at && $mounted_at != "$mountpoint" ]]; then
  die "$lvpath is mounted at $mounted_at, not $mountpoint"
fi
if [[ -z $mounted_at ]]; then
  ! findmnt -n --mountpoint "$mountpoint" >/dev/null || die "something else is mounted at $mountpoint"
  if [[ -d $mountpoint ]]; then
    [[ -z $(ls -A -- "$mountpoint") ]] || die "$mountpoint is not empty; refusing to hide its files"
  else
    run mkdir -p -- "$mountpoint"
  fi
  run chattr +i "$mountpoint" || say "warning: could not make the empty $mountpoint immutable"
  run mount -t xfs -o noatime -- "$lvpath" "$mountpoint"
fi

# fstab: by LV path, never by UUID, which an XFS snapshot shares with its origin. nofail keeps the host booting
# without the disk; x-systemd.before orders the mount before Docker starts the engine.
entry="$lvpath $mountpoint xfs defaults,noatime,nofail,x-systemd.before=docker.service,x-systemd.device-timeout=60s 0 0"
existing=$(awk -v m="$mountpoint" -v d="$lvpath" '$1 !~ /^#/ && ($2 == m || $1 == d)' "$fstab" 2>/dev/null || true)
if [[ -z $existing ]]; then
  if (( dry )); then
    echo "would append to $fstab: $entry"
  else
    cp -p -- "$fstab" "$fstab.bak-data-disk-$(date -u +%Y%m%dT%H%M%SZ)"
    printf '# Windlass engine data (deploy/selfhost/data-disk.sh)\n%s\n' "$entry" >> "$fstab"
    if [[ $fstab == /etc/fstab ]] && command -v systemctl >/dev/null; then systemctl daemon-reload || true; fi
  fi
elif [[ $(wc -l <<< "$existing") != 1 || $(awk '{ print $1, $2, $3 }' <<< "$existing") != "$lvpath $mountpoint xfs" ]]; then
  die "$fstab already has another entry for $mountpoint or $lvpath: $existing"
fi

# The engine's data directory, laid out like the image's /var/lib/rivet.
data=$mountpoint/data
for dir in "$data" "$data/log" "$data/objects"; do
  [[ -d $dir ]] || run mkdir -m 700 -- "$dir"
done
run chown "$owner" -- "$data" "$data/log" "$data/objects"
run chmod 700 -- "$data"

if (( dry )); then
  say "dry run: nothing was changed"
else
  say "ready: set SELFHOST_DATA_DIR=$data in the stack env file (in place of SELFHOST_VOLUME)"
fi
