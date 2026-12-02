#!/usr/bin/env bash
set -euo pipefail

# Give this bootstrap explicit signed sources even if the runner uses a
# dynamic mirror list. Other steps keep the runner's default configuration.
apt_dir=$(mktemp -d /tmp/gi-browser-apt.XXXXXXXX)
chmod 755 "$apt_dir"
mkdir "$apt_dir/empty"
for pocket in noble noble-updates noble-security; do
  echo "deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu $pocket main restricted universe multiverse"
done > "$apt_dir/ubuntu.list"
echo "Dir::Etc::sourcelist \"$apt_dir/ubuntu.list\";" > "$apt_dir/config"
echo "Dir::Etc::sourceparts \"$apt_dir/empty\";" >> "$apt_dir/config"
scoped_apt=(sudo env "APT_CONFIG=$apt_dir/config")

probe=fonts-wqy-zenhei
if [[ " $* " == *" webkit "* ]]; then
  probe=libflite1
  command -v pdftotext || ("${scoped_apt[@]}" apt-get update -qq && "${scoped_apt[@]}" apt-get install -y poppler-utils)
fi

python -m pip install requests==2.32.5 playwright==1.60.0
"${scoped_apt[@]}" "$(command -v python)" -m playwright install-deps "$@"
package_uri=$(APT_CONFIG="$apt_dir/config" apt-get --print-uris download "$probe")
if [[ "$package_uri" != *"https://archive.ubuntu.com/ubuntu/"* ]]; then
  echo "::error::Browser package did not resolve from the configured Ubuntu archive"
  exit 1
fi
echo "Verified browser package source ($probe): https://archive.ubuntu.com/ubuntu/"
python -m playwright install "$@"
