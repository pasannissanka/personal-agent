# Shared by install.sh and the scripts of the package, which take it in (installer/stage.ts). For sh.
root=/usr/lib/homenode
profile=/etc/apparmor.d/homenode

# Lets the installed hn-jail make user namespaces, where AppArmor would block them.
load_profile() {
  if [ "$(cat /sys/module/apparmor/parameters/enabled 2>/dev/null)" != Y ]; then
    echo "AppArmor is not on, so its profile is not needed."
  elif [ ! -e /etc/apparmor.d/abi/4.0 ]; then
    echo "AppArmor here is older than 4.0 and cannot block user namespaces, so its profile is not needed."
  else
    install -m 644 "$1" "$profile"
    apparmor_parser --replace "$profile"
  fi
}

drop_profile() {
  if [ -e "$profile" ]; then
    apparmor_parser --remove "$profile" || true # it may not be loaded
    rm -f "$profile"
  fi
}
