(()=>{window.O.api.invoke('window:openEffects').then(r=>{document.title='FX:'+JSON.stringify(r)}).catch(e=>{document.title='FXERR:'+e.message});return 'called'})()
