(()=>{const row=[...document.querySelectorAll('.skin-pose-row')].pop();const b=[...row.querySelectorAll('button')].find(x=>x.textContent.includes('潜行'));if(b)b.click();return 'ok'})()
