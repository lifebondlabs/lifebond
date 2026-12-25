const fs=require('fs'),solc=require('solc'),ganache=require('ganache'),{ethers}=require('ethers');
const src={};for(const d of ['src','test/mocks'])for(const f of fs.readdirSync(d))src[d+'/'+f]={content:fs.readFileSync(d+'/'+f,'utf8')};
const out=JSON.parse(solc.compile(JSON.stringify({language:'Solidity',sources:src,settings:{evmVersion:'shanghai',optimizer:{enabled:true,runs:200},outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}}),
 {import:p=>({contents:fs.readFileSync('node_modules/'+p,'utf8')})}));
if(out.errors){out.errors.forEach(e=>console.log(e.formattedMessage));if(out.errors.some(e=>e.severity==='error'))process.exit(1)}
const art=(f,n)=>out.contracts[(f.startsWith('Mock')?'test/mocks/':'src/')+f+'.sol'][n];
const near=(a,b)=>a>b-20n&&a<b+20n;
let pass=0,fail=0;const ok=(c,m)=>{c?pass++:fail++;if(!c)console.log('FAIL',m)};
(async()=>{
 const g=ganache.provider({logging:{quiet:true},chain:{hardfork:'shanghai'},wallet:{totalAccounts:34}});
 const p=new ethers.BrowserProvider(g,undefined,{cacheTimeout:-1});const S=async i=>p.getSigner(i);
 const admin=await S(0),D=30*86400;
 const dep=async(f,n,...a)=>{const x=art(f,n);const c=await new ethers.ContractFactory(x.abi,x.evm.bytecode.object,admin).deploy(...a);await c.waitForDeployment();return c};
 const usdc=await dep('MockUSDC','MockUSDC');
 const a1=await dep('MockAdapter','MockAdapter',usdc.target),a2=await dep('MockAdapter','MockAdapter',usdc.target);
 const mgr=await dep('LendingManager','LendingManager',usdc.target,admin.address,[a1.target,a2.target]);
 await (await a1.setManager(mgr.target)).wait();await (await a2.setManager(mgr.target)).wait();
 const tr=await dep('Treasury','Treasury',usdc.target,admin.address,Array(4).fill(10000000n));
 const pp=await dep('PublicPool','PublicPool',usdc.target,tr.target);
 const fac=await dep('LifeBondFactory','LifeBondFactory',mgr.target,admin.address,pp.target,D,D,3*D);
 await (await pp.setFactory(fac.target)).wait();await (await mgr.setFactory(fac.target)).wait();
 const pool=await fac.publicPool(),bal=a=>usdc.balanceOf(a),u=n=>BigInt(n)*1000000n;
 const tx=async t=>(await t).wait();
 const reverts=async(fn,m)=>{try{await tx(fn());ok(false,m)}catch{ok(true)}};
 const warp=async s=>{await g.request({method:'evm_increaseTime',params:[s]});await g.request({method:'evm_mine',params:[]})};
 const mk=async(i,months)=>{const s=await S(i);await tx(fac.connect(s).createVault(months,u(10000),true,2000));
  const v=new ethers.Contract(await fac.vaultOf(s.address),art('LifeBondVault','LifeBondVault').abi,s);
  await tx(usdc.mint(s.address,u(20000)));await tx(usdc.connect(s).approve(v.target,u(20000)));return[v,s]};
 // full run for each term
 let i=1;for(const m of [36,48,60]){const[v,s]=await mk(i++,m);
  await reverts(()=>v.deposit(u(1999)),'small down');await tx(v.deposit(u(2000)));ok(near(await v.balance(),u(1980)),'down split');
  const pay=await v.installment();let n=0;while(!await v.matured()){await tx(v.deposit(pay));n++;await warp(D)}
  ok(n===m,'payments '+m+' got '+n);const b=await v.balance();ok(near(b,u(10000)),'goal');
  console.log(m,'months: monthly',ethers.formatUnits(pay,6));
  await reverts(()=>v.deposit(1n),'after goal');const fees=await v.poolFees(),before=await bal(s.address);ok(fees>u(100),'fees tracked');await tx(v.withdraw());ok(near(await bal(s.address)-before,b+fees),'no fee at goal, pool fees back');ok(await v.rebated()===fees,'rebated once');await tx(v.claimRebate());ok(near(await bal(s.address)-before,b+fees),'no second rebate')}
 // early exit 3%, pause blocks deposits but not withdrawals
 let[v,s]=await mk(4,48);await tx(v.deposit(u(2000)));
 await reverts(()=>fac.connect(s).setPaused(true),'non-admin pause');await tx(fac.setPaused(true));
 await reverts(()=>v.deposit(u(200)),'paused deposit');
 let before=await bal(s.address);await tx(v.withdraw());ok(near(await bal(s.address)-before,1920600000n),'3% exit');await tx(fac.setPaused(false));
 await reverts(()=>v.withdraw(),'double withdraw');
 await tx(fac.connect(s).createVault(36,u(10000),true,2000));ok(true);
 // stranger cannot touch
 [v,s]=await mk(5,48);await tx(v.deposit(u(2000)));
 await reverts(()=>v.connect(admin).withdraw(),'admin withdraw');await reverts(()=>fac.connect(s).createVault(48,u(10000),true,2000),'second vault');
 // late but inside window: can catch up
 await warp(D+D+3*D-3600);ok(!await v.isLapsed(),'still open');await tx(v.deposit(u(200)));ok(true);
 // lapse and 5%
 [v,s]=await mk(6,48);await tx(v.deposit(u(2000)));await reverts(()=>v.closeLapsed(),'early close');
 await warp(5*D+60);ok(await v.isLapsed(),'lapsed');await reverts(()=>v.deposit(u(200)),'late deposit');
 await tx(v.connect(admin).closeLapsed());ok(near(await v.value(),1881000000n),'5% fee');
 await warp(365*D/30);before=await bal(s.address);await tx(v.withdraw());ok(near(await bal(s.address)-before,1881000000n),'claim later, no 2nd fee');
 // withdrawing a lapsed vault before anyone closes it still costs 5%
 [v,s]=await mk(7,60);await tx(v.deposit(u(2000)));await warp(6*D);before=await bal(s.address);await tx(v.withdraw());ok(near(await bal(s.address)-before,1881000000n),'5% unclosed');
 ok(await bal(pool)>0n,'pool funded');

 // member fees sit in the reserve; protocol money sits apart
 const s8=await S(8),s9=await S(9);
 ok(await bal(pool)===await pp.reserved(),'reserve is exactly the fees owed');ok(await bal(tr.target)>0n,'treasury funded');
 await tx(usdc.mint(s8.address,u(1000)));await tx(usdc.connect(s8).approve(mgr.target,u(1000)));await tx(mgr.connect(s8).deposit(u(1000),s8.address));
 const T=await mgr.totalAssets();
 await reverts(()=>mgr.connect(s8).allocate(0,u(1)),'non-admin allocate');
 await reverts(()=>mgr.allocate(0,T*51n/100n),'over 50%');
 await tx(mgr.allocate(0,T*50n/100n));ok(true);
 await reverts(()=>mgr.allocate(1,T*31n/100n),'breaks reserve');
 await tx(mgr.allocate(1,T*30n/100n));ok(await mgr.idle()*100n>=T*19n,'reserve kept');
 await reverts(()=>a1.connect(s8).redeem(1n),'direct redeem');
 // yield raises share value
 let sh=await mgr.balanceOf(s8.address);const v0=await mgr.convertToAssets(sh);
 await tx(usdc.mint(a1.target,T/10n));const v1=await mgr.convertToAssets(sh);ok(v1>v0*109n/100n,'yield');
 // pause blocks deposits, never withdrawals; pulls from platforms
 await tx(mgr.setPaused(true));await tx(usdc.mint(s9.address,u(10)));await tx(usdc.connect(s9).approve(mgr.target,u(10)));
 await reverts(()=>mgr.connect(s9).deposit(u(10),s9.address),'paused');
 const b0=await bal(s8.address);await tx(mgr.connect(s8).redeem(sh,s8.address,s8.address));ok(await bal(s8.address)-b0>=v1-2n,'withdraw while paused');
 // a platform loss lowers value
 const w0=await mgr.totalAssets();await tx(a2.simulateLoss((await a2.totalAssets())/2n));ok(await mgr.totalAssets()<w0,'loss shows');

 // yield, spread and loss on fresh vaults (new platforms state)
 await tx(mgr.setPaused(false));
 const fund=async()=>{const t=await mgr.totalAssets();const have=await a1.totalAssets();const want=t/2n;if(want>have)await tx(mgr.allocate(0,want-have))};
 [v,s]=await mk(10,48);await tx(v.deposit(u(2000)));await fund();
 let val=await v.value();await tx(usdc.mint(a1.target,(await mgr.totalAssets())/10n));
 let up=await v.value(),net=await v.balance();ok(up>val&&net<up&&net>u(1980),'spread applies to gain');
 ok(near(up-net,(up-await v.principal())/2n),'starts at 50%');
 before=await bal(s.address);await tx(v.withdraw());ok(near(await bal(s.address)-before,net*97n/100n),'exit after yield');
 // ramp: share rises with progress, ends near 80%, 100% after the goal
 {const[w,ws]=await mk(9,48);await tx(w.deposit(u(2000)));await fund();ok(await w.memberShareBps()===5000n,'start 50%');
  const pm=await w.installment();let last=5000n,n=0,high=0n;
  while(!await w.matured()&&n<60){await tx(usdc.mint(a1.target,(await mgr.totalAssets())/300n));await tx(w.deposit(pm));await warp(D);n++;
   if(!await w.matured()){const r=await w.memberShareBps();ok(r>=last&&r<=8000n,'rises '+r);last=r;high=r}}
  ok(await w.matured()&&high>7400n,'ends near 80 '+high);ok(await w.memberShareBps()===10000n,'100% after');
  const b=await w.balance();await tx(usdc.mint(a1.target,(await mgr.totalAssets())/100n));ok(await w.balance()===await w.value()&&await w.balance()>b,'keeps all');}
 [v,s]=await mk(11,48);await tx(v.deposit(u(2000)));await fund();
 await tx(a1.simulateLoss((await a1.totalAssets())));
 ok(await v.value()<u(1980)*60n/100n,'loss hits member');ok(await v.value()>u(1980)*40n/100n,'about half at most');
 const pay=await v.installment();for(let k=0;k<48;k++){if(await v.matured())break;await tx(v.deposit(pay));await warp(D)}
 await reverts(()=>v.claimRebate(),'no rebate before goal');ok(!await v.matured()&&await v.nextDue()===0n,'full schedule after loss');await warp(400*86400);ok(!await v.isLapsed(),'no lapse after all payments');
 await tx(usdc.mint(s.address,u(20000)));await tx(usdc.connect(s).approve(v.target,u(20000)));await tx(v.deposit(u(20000)));ok(await v.matured(),'top up to goal');
 let held=0n;const count=await fac.vaultCount();for(let i=0;i<Number(count);i++){const a=await fac.allVaults(i);held+=await new ethers.Contract(a,art('LifeBondVault','LifeBondVault').abi,p).value()}
 ok(count===11n&&held>0n,'vault list '+count);
 // goal range $1,000 to $20,000
 {const gs=await S(0);await reverts(()=>fac.connect(gs).createVault(48,u(999),true,2000),'below range');await reverts(()=>fac.connect(gs).createVault(48,u(20001),true,2000),'above range');
  for(const G of [5000,12500,20000]){await tx(fac.connect(gs).createVault(36,u(G),true,2000));
   const w=new ethers.Contract(await fac.vaultOf(gs.address),art('LifeBondVault','LifeBondVault').abi,gs);
   await tx(usdc.mint(gs.address,u(30000)));await tx(usdc.connect(gs).approve(w.target,u(30000)));
   ok(await w.DOWN()===u(G)/5n,'down 20% '+G);await reverts(()=>w.deposit(u(G)/5n-1n),'small down '+G);await tx(w.deposit(await w.DOWN()));
   const q=await w.installment();let n=0;while(!await w.matured()&&n<40){await tx(w.deposit(q));await warp(D);n++}
   ok(n===36&&near(await w.balance(),u(G)),'reaches '+G+' in '+n);console.log('goal',G,'monthly',ethers.formatUnits(q,6));await tx(w.withdraw())}}
 // yield carries a vault to goal: withdraw without poking pays no exit fee and rebates
 {const[w,ws]=[...await mk(8,48)];await tx(w.deposit(u(2000)));await tx(w.deposit(u(7800)));await fund();ok(!await w.matured(),'just short');
  await tx(usdc.mint(a1.target,(await mgr.totalAssets())/5n));const fees=await w.poolFees(),b=await w.balance(),h=await bal(ws.address);ok(b>=u(10000),'yield reached goal');
  await reverts(()=>pp.connect(ws).rebate(ws.address,u(1)),'stranger rebate');await reverts(()=>pp.connect(ws).setFactory(ws.address),'factory fixed');
  await tx(w.withdraw());ok(await w.matured()&&await bal(ws.address)-h>=b+fees-20n,'matures on withdraw')}
 // rebate money stays whole even if lending loses everything; early leavers free their part
 {const[x,xs]=await mk(12,36);const r0=await pp.reserved();await tx(x.deposit(u(2000)));ok(await pp.reserved()===r0+await x.poolFees(),'fee reserved');await tx(x.withdraw());ok(await pp.reserved()===r0,'released on early exit');
  const[y,ys]=await mk(13,36);await tx(y.deposit(u(2000)));await tx(a1.simulateLoss(await a1.totalAssets()));await tx(a2.simulateLoss(await a2.totalAssets()));
  await tx(y.deposit(u(20000)));ok(await y.matured(),'finishes after loss');const f=await y.poolFees(),b=await y.balance(),h=await bal(ys.address);
  await tx(y.withdraw());ok(await y.rebated()===f&&await bal(ys.address)-h>=b+f-5n,'full rebate after total platform loss');
  await reverts(()=>pp.connect(xs).noteFee(u(1)),'stranger note');await reverts(()=>pp.connect(xs).release(u(1)),'stranger release');ok(await bal(pool)>=await pp.reserved(),'reserve covered')}
 // no-lending vault: nothing is lent, losses and yield cannot touch it
 const mkS=async(i,months)=>{const s=await S(i);await tx(fac.connect(s).createVault(months,u(10000),false,2000));
  const v=new ethers.Contract(await fac.vaultOf(s.address),art('LifeBondVault','LifeBondVault').abi,s);
  await tx(usdc.mint(s.address,u(20000)));await tx(usdc.connect(s).approve(v.target,u(20000)));return[v,s]};
 {const[v,s]=await mkS(14,36);const m0=await mgr.totalAssets();await tx(v.deposit(u(2000)));
  ok(await mgr.balanceOf(v.target)===0n&&await mgr.totalAssets()===m0,'nothing lent');ok(await bal(v.target)===u(1980),'held in vault');
  await tx(a1.simulateLoss(await a1.totalAssets()));ok(await v.balance()===u(1980),'loss cannot reach it');ok(await v.memberShareBps()===10000n,'no yield share');
  const q=await v.installment(),t0=await bal(tr.target);let n=0;while(!await v.matured()&&n<40){await tx(v.deposit(q));await warp(D);n++}
  ok(n===36,'finishes in 36');const f=await v.poolFees(),b=await v.balance(),h=await bal(s.address);await tx(v.withdraw());
  ok(near(await bal(s.address)-h,b+f),'balance and fees back');ok(await bal(tr.target)===t0,'treasury earned nothing')}
 {const[v,s]=await mkS(15,48);await tx(v.deposit(u(2000)));const h=await bal(s.address),t0=await bal(tr.target);await tx(v.withdraw());
  ok(await bal(s.address)-h===u(1980)*97n/100n,'3% to leave');ok(await bal(tr.target)-t0===u(1980)*3n/100n+u(20),'fee and released part to treasury')}
 // treasury: only the admin spends; no one else can move reserve money
 await reverts(()=>tr.connect(s9).announce(s9.address,u(1),0,'x'),'stranger spend');
 {const h=await bal(s9.address);await reverts(()=>tr.announce(s9.address,u(11),0,'x'),'over category limit');
  await tx(tr.announce(s9.address,u(6),0,'audit'));await reverts(()=>tr.execute(0),'before delay');await tx(tr.announce(s9.address,u(6),0,'audit 2'));
  await tx(tr.announce(s9.address,u(1),1,'legal'));await tx(tr.cancel(2));await warp(3*86400);await reverts(()=>tr.execute(2),'cancelled');
  await reverts(()=>tr.connect(s9).execute(0),'stranger execute');await tx(tr.execute(0));ok(await bal(s9.address)-h===u(6),'admin spends after delay');
  await reverts(()=>tr.execute(0),'twice');await reverts(()=>tr.execute(1),'monthly limit')}
 // a frozen platform cannot block the other one
 {const[v,s]=await mk(16,48);await tx(v.deposit(u(2000)));
  const T2=await mgr.totalAssets(),room=async(a)=>{const have=await a.totalAssets(),want=T2*30n/100n;if(want>have)try{await tx(mgr.allocate(a===a1?0:1,want-have))}catch{}};
  await room(a1);await room(a2);await tx(a1.setFrozen(true));
  const liquid=await mgr.idle()+await a2.totalAssets(),need=await v.value();ok(liquid>need,'enough elsewhere');
  const h=await bal(s.address);await tx(v.withdraw());ok(await bal(s.address)>h,'withdraws while first platform frozen');await tx(a1.setFrozen(false))}
 // not enough anywhere else: the whole withdrawal is refused and nothing changes
 {const[v,s]=await mk(17,48);await tx(v.deposit(u(2000)));await tx(a1.setFrozen(true));await tx(a2.setFrozen(true));
  const sh=await mgr.balanceOf(mgr.target),idle=await mgr.idle();if(idle<await v.value()){await reverts(()=>v.withdraw(),'refused when truly stuck');ok(!await v.closed(),'still open')}
  await tx(a1.setFrozen(false));await tx(a2.setFrozen(false));await tx(v.withdraw());ok(await v.closed(),'works after thaw')}
 // a lender that cannot even report its balance never touches a no-lending vault
 {const[v,s]=await mkS(26,36);await tx(v.deposit(u(2000)));await tx(a1.setBroken(true));
  await tx(v.deposit(await v.installment()));const b=await v.balance(),h=await bal(s.address);await tx(v.withdraw());
  ok(await bal(s.address)-h===b-b*300n/10000n,'no-lending works with broken lender');await tx(a1.setBroken(false))}
 // partial liquidity and several withdrawals in one block
 {const list=[];for(const i of [28,29]){const[v]=await mk(i,48);await tx(v.deposit(u(2000)));list.push(v)}
  const t=await mgr.totalAssets();for(const[k,a] of [[0,a1],[1,a2]]){const want=t*40n/100n,have=await a.totalAssets();if(want>have)try{await tx(mgr.allocate(k,want-have))}catch{}}
  const one=await list[0].value(),idle=await mgr.idle(),short=(one*3n/2n>idle?one*3n/2n-idle:0n);
  await tx(a1.setLimit(short));await tx(a2.setLimit(0));const nonce=[];
  await g.request({method:'miner_stop',params:[]});
  for(const v of list)nonce.push(await v.withdraw({gasLimit:3000000}));
  await g.request({method:'miner_start',params:[]});
  const res=[];for(const x of nonce)try{await x.wait();res.push(true)}catch{res.push(false)}
  ok(res[0]&&!res[1],'first served, second refused '+res);ok(!await list[1].closed()&&await list[1].balance()>0n,'refused member keeps vault and pays nothing');
  await tx(a1.setLimit(ethers.MaxUint256));await tx(a2.setLimit(ethers.MaxUint256));await tx(list[1].withdraw());ok(await list[1].closed(),'retry works')}
 // random actions: the reserve always equals what is owed
 {let seed=7;const rnd=n=>(seed=(seed*48271)%2147483647)%n;const list=[];
  for(let i=18;i<26;i++)list.push((await(rnd(2)?mk:mkS)(i,[36,48,60][rnd(3)]))[0]);
  const base=await pp.reserved();let good=true;
  for(let k=0;k<90;k++){const v=list[rnd(list.length)],act=rnd(10);
   try{if(act<6)await tx(v.deposit((await v.totalPaid())===0n?await v.DOWN():await v.installment()));else if(act===6)await tx(v.withdraw());else if(act===7)await tx(v.closeLapsed());else await warp(D*(1+rnd(3)))}catch{}
   let owed=base;for(const x of list)if(!(await x.closed())||await x.matured())owed+=await x.poolFees()-await x.rebated();
   const r=await pp.reserved();if(await bal(pool)!==r)good=false;if(r>owed)good=false}
  ok(good,'reserve stays exact through random actions')}
 // write-off and recovery, members leaving at different times
 {await tx(mgr.setPaused(false));const list=[];for(const i of [30,31,32]){const[v,x]=await mk(i,48);await tx(v.deposit(u(2000)));list.push([v,x])}
  const want=(await mgr.totalAssets())*40n/100n,have=await a1.totalAssets();if(want>have)await tx(mgr.allocate(0,want-have));
  const lost=await a1.totalAssets();ok(lost>0n,'money at the platform');await tx(a1.setBroken(true));
  const[A,as]=list[0],[B,bs]=list[1],[C]=list[2];
  await reverts(()=>A.withdraw(),'no price, no withdrawal');await reverts(()=>mgr.totalAssets(),'unreadable');await reverts(()=>mgr.writeOff(0),'no notice');
  await reverts(()=>mgr.announceWriteOff(1,'r','e'),'healthy platform');await reverts(()=>mgr.connect(s9).announceWriteOff(0,'r','e'),'stranger');
  await reverts(()=>mgr.announceWriteOff(0,'','e'),'no reason');await reverts(()=>mgr.announceWriteOff(0,'r',''),'no evidence');
  await tx(mgr.announceWriteOff(0,'platform hacked','https://example.com/report'));await tx(mgr.cancelWriteOff(0,'recheck'));await warp(8*86400);await reverts(()=>mgr.writeOff(0),'cancelled notice');
  await tx(mgr.announceWriteOff(0,'platform hacked','https://example.com/report'));await reverts(()=>mgr.writeOff(0),'too early');await warp(8*86400);await tx(mgr.writeOff(0));
  const units=await mgr.pocketSupply(),sa=await mgr.balanceOf(A.target),sb=await mgr.balanceOf(B.target),sc=await mgr.balanceOf(C.target);
  await reverts(()=>mgr.announceWriteOff(1,'r','e'),'only one');await reverts(()=>C.deposit(u(170)),'no deposits after write-off');
  await tx(A.withdraw());ok(await A.closed(),'A leaves before recovery');
  // first half comes back
  await tx(a1.setLimit(lost/2n));await tx(mgr.recover());ok(await mgr.recovered()===lost/2n,'half recovered');
  let h=await bal(as.address);await tx(A.claimRecovery());ok(near(await bal(as.address)-h,lost/2n*sa/units),'A gets its half though gone');
  h=await bal(as.address);await tx(A.claimRecovery());ok(await bal(as.address)===h,'no double claim');
  const valueB=await B.value();await tx(B.withdraw());ok(await B.closed(),'B leaves between tranches');ok(await bal(mgr.target)>=await mgr.recovered()-await mgr.recoveryPaid(),'recovery money untouched');
  // the rest comes back
  await tx(a1.setLimit(ethers.MaxUint256));await tx(mgr.recover());
  h=await bal(as.address);await tx(A.claimRecovery());ok(near(await bal(as.address)-h,lost*sa/units-lost/2n*sa/units),'A second part');
  h=await bal(bs.address);await tx(B.claimRecovery());ok(near(await bal(bs.address)-h,lost*sb/units),'B full part, claimed late');
  const cs=list[2][1];h=await bal(cs.address);await tx(C.connect(s9).claimRecovery());ok(near(await bal(cs.address)-h,lost*sc/units),'stranger can trigger, C is paid');
  ok(await mgr.recovered()>=await mgr.recoveryPaid(),'never over-paid');await tx(C.withdraw());ok(await C.closed(),'C leaves last')}
 console.log(pass,'passed,',fail,'failed');process.exit(fail?1:0);
})();
