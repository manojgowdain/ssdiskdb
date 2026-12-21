"""Check role enforcement and credential visibility through the dashboard HTTP API."""
import json
from urllib.error import HTTPError
from urllib.request import Request, urlopen

def check(url, admin):
    def call(cookie, method, path, data=None, status=200):
        req = Request(url+"/api/"+path, None if data is None else json.dumps(data).encode(),
                      {"Cookie":cookie, "Content-Type":"application/json"}, method=method)
        try:
            response = urlopen(req, timeout=5)
        except HTTPError as error:
            response = error
        with response:
            assert response.status == status, (method,path,response.status)
            body=response.read().decode()
            return (json.loads(body) if body and body!="OK" else body), response.headers
    accounts={}
    for role in ("senior", "junior"):
        data={"username":role,"role":role,"password":"test-account-pass","adminPassword":"test-dashboard-only"}
        call(admin,"POST","subaccounts",data)
        _,headers=call("","POST","login",data)
        accounts[role]=headers["Set-Cookie"].split(";")[0]
    assert len(call(admin,"GET","subaccounts")[0])==2
    call("","GET","backups",status=401)
    for role in accounts:
        call(accounts[role],"GET","backups",status=403)
        call(accounts[role],"GET","backups/file?name=blocked.ssdbak",status=403)
        call(accounts[role],"GET","pubsub/channels")
    call(accounts["junior"],"POST","pubsub/publish",{"channel":"role-test","message":"blocked"},403)
    assert call(accounts["senior"],"POST","pubsub/publish",{"channel":"role-test","message":"allowed"})[0]=={"receivers":0}
    address={"address":"registry-test"}
    call(accounts["senior"],"POST","servers",address)
    key=call(admin,"GET","servers")[0][0]["apiKey"]
    assert key and call(accounts["senior"],"GET","servers")[0][0]["apiKey"]=="••••••••"
    call(accounts["junior"],"GET","servers",status=403)
    call(accounts["senior"],"POST","servers/reissue-key",address,403)
    call(accounts["senior"],"GET","subaccounts",status=403)
    assert call(admin,"POST","servers/reissue-key",address)[0]["apiKey"]!=key
    call(accounts["senior"],"POST","servers/toggle-block",address)
    assert call(admin,"GET","servers")[0][0]["blocked"]
    call(admin,"DELETE","servers",address)
    call(admin,"DELETE","servers",address,404)
    for role in accounts:
        call(admin,"DELETE","subaccounts",{"username":role,"adminPassword":"test-dashboard-only"})
        assert not call(accounts[role],"GET","session")[0]["authenticated"]
