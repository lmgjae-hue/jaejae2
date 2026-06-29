@echo off
cd /d C:\Users\세미\Downloads\test\jaejae2
"C:\Program Files\Git\bin\git.exe" add -A
"C:\Program Files\Git\bin\git.exe" -c user.name=jaejae2 -c user.email=jaejae2@users.noreply.github.com commit -m "Initial commit: Press Release PDF Analyzer with MiniMax minimax-m3 integration"
"C:\Program Files\Git\bin\git.exe" log --oneline -1
