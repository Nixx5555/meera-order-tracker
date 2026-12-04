; Allow other shop PCs to reach the Order Tracker server (TCP 3000) and auto-discovery (UDP 41234).
!macro customInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Order Tracker"'
  nsExec::Exec 'netsh advfirewall firewall add rule name="Order Tracker" dir=in action=allow program="$INSTDIR\Order Tracker.exe" enable=yes profile=any'
!macroend

!macro customUnInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Order Tracker"'
!macroend
