O.api.invoke('rooms:create',{name:'诊断房',localPort:64702,maxPlayers:8,mcVersion:'1.20.1'}).then(r=>JSON.stringify(r)).catch(e=>'ERR '+e.message)
