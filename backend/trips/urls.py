from django.urls import path
from rest_framework.routers import SimpleRouter

from . import views

app_name = "trips"

router = SimpleRouter(trailing_slash=False)
router.register("trips", views.TripViewSet, basename="trip")

urlpatterns = [
    path("health", views.health, name="health"),
    path("geocode", views.geocode, name="geocode"),
    path("reverse-geocode", views.reverse_geocode, name="reverse-geocode"),
    *router.urls,
]
