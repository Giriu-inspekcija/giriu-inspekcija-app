"""Portable walking-marker check used from the signed-in desktop and phone acceptance flow."""
from playwright.sync_api import expect


def exercise_live_marker(page, selected):
    page.evaluate("""() => {
      const session=window.__walk={stops:[],starts:0};
      Object.defineProperty(navigator,'geolocation',{configurable:true,value:{
        watchPosition(ok,fail){session.ok=ok;session.fail=fail;return ++session.starts;},
        clearWatch(id){session.stops.push(id);}
      }});
      session.step=(lng,accuracy)=>session.ok({coords:{latitude:55.2,longitude:lng,accuracy}});
    }""")
    button=page.locator('#mapWorkspaceHost #mapMyLocation')
    dot=page.locator('#mapGpsDot')
    expect(button).to_have_attribute('aria-pressed','false')
    button.click()
    page.evaluate('window.__walk.step(24,5)')
    expect(dot).to_be_visible()
    x=dot.evaluate('e=>parseFloat(e.style.left)')
    page.evaluate('window.__walk.step(24.00035,5)')
    assert dot.evaluate('e=>parseFloat(e.style.left)')>x+8
    page.evaluate('window.__walk.step(24.0007,9)')
    assert dot.evaluate('e=>parseFloat(e.style.left)')>x+20
    assert page.locator('#incidentPointList .point-row > span').all_text_contents()==selected
    page.evaluate('window.__walk.fail({code:2})')
    expect(dot).to_be_hidden()
    page.evaluate('window.__walk.step(24.0008,6)')
    expect(dot).to_be_visible()
    button.click()
    page.evaluate('window.__walk.step(24.001,4)')
    expect(dot).to_be_hidden()
    assert page.evaluate('window.__walk.stops')==[1]
    button.click()
    page.evaluate('window.__walk.step(24.002,4)')
    expect(dot).to_be_visible()
    assert page.evaluate('window.__walk.starts')==2
