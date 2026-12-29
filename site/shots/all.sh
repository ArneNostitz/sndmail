cd "$(dirname "$0")"
go(){ env $2 timeout 90 node final.js $1 2>&1 | grep -v -i "experimental\|trace-warn"; }
for x in ${@:-"full" clean unsub label tasks keys chat alias sender files code helper dark}; do case $x in full|sender) go $x DETAILS=true;; chat) go $x VIEW=chat;; dark) go $x "THEME=dark DETAILS=true";; *) go $x A=1;; esac & [ $(jobs -r|wc -l) -ge 4 ] && wait -n; done; wait
